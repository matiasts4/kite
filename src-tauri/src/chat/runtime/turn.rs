use crate::chat::drivers::declaration;
use crate::chat::recipe::apply_recipe;
use crate::chat::session::{
    RecipeSnapshot, SendReceipt, SessionManager, SessionMode, SessionSpec, SessionState,
    SessionTransport,
};
use crate::chat::threads::{
    apply_derived_title_if_needed, chat_item, is_internal_dispatch_prompt, load_thread,
    replace_thread, touch, upsert_item,
};
use crate::chat::utils::{chat_log, now_ms};
use crate::persist::{persist, threads};
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant};
use uuid::Uuid;

use super::pipeline::{flush_pipeline_deltas, set_thread_field};
use super::settle::{finish_run, finish_run_with_options};
use super::spawn::launch_provider;
use super::state::{
    bounded_notice, emit_note_item, emit_notice_item, live_cv, live_turns, prune_stale_runs,
    session_manager, sync_thread_provider_session_id_for_provider, ManagedSendError, SendBinding,
    TurnRun,
};
use super::stream_json::{
    emit_deltas, handle_stream_json_line, handle_stream_json_value, record_turn_failure,
};

/// Sends one turn through the session manager with a caller-supplied lasting
/// wire. The manager never picks a driver mode on its own, so a spec that was
/// not declared persistent is rejected before anything is attached.
pub fn managed_send(
    manager: &mut SessionManager,
    spec: SessionSpec,
    transport: Box<dyn SessionTransport>,
    command_id: &str,
    prompt: &str,
) -> Result<SendReceipt, ManagedSendError> {
    if spec.mode != SessionMode::Persistent {
        return Err(ManagedSendError::Start(
            "the session manager only accepts a declared persistent route".to_string(),
        ));
    }
    let thread_id = spec.thread_id.clone();
    manager
        .attach(spec, transport)
        .map_err(|error| ManagedSendError::Start(error.to_string()))?;
    match manager.start(&thread_id) {
        Ok(_) => manager
            .send_turn(&thread_id, command_id, prompt)
            .map_err(|error| ManagedSendError::Turn(error.to_string())),
        Err(error) => Err(ManagedSendError::Start(error.to_string())),
    }
}

/// Sends one turn after a caller-owned preparation step completes. The step
/// runs before the session is attached, so it is also before any process
/// starts: an agent recipe is already on disk when the provider launches. A
/// preparation failure never reaches a provider and is never retried as a
/// second command.
pub fn managed_send_prepared<F>(
    manager: &mut SessionManager,
    spec: SessionSpec,
    transport: Box<dyn SessionTransport>,
    command_id: &str,
    prompt: &str,
    prepare: F,
) -> Result<SendReceipt, ManagedSendError>
where
    F: FnOnce() -> Result<(), String>,
{
    if spec.mode != SessionMode::Persistent {
        return Err(ManagedSendError::Start(
            "the session manager only accepts a declared persistent route".to_string(),
        ));
    }
    let thread_id = spec.thread_id.clone();
    prepare().map_err(ManagedSendError::Prepare)?;
    manager
        .attach(spec, transport)
        .map_err(|error| ManagedSendError::Start(error.to_string()))?;
    match manager.start(&thread_id) {
        Ok(_) => manager
            .send_turn(&thread_id, command_id, prompt)
            .map_err(|error| ManagedSendError::Turn(error.to_string())),
        Err(error) => Err(ManagedSendError::Start(error.to_string())),
    }
}

/// Whether the next send needs a new provider process. A running, waiting, or
/// completed persistent session still owns its process; every other state
/// starts a generation, and an agent thread applies the current recipe first.
pub fn starts_new_session(state: Option<SessionState>) -> bool {
    !matches!(
        state,
        Some(
            SessionState::Running
                | SessionState::Waiting
                | SessionState::Completed
                | SessionState::Idle
                | SessionState::Resurrecting
        )
    )
}

/// Writes the agent recipe into the directory the session will use. A loose
/// chat has no recipe and writes nothing. The return value reports whether a
/// recipe was applied.
pub fn apply_agent_recipe(cwd: &Path, recipe: Option<&RecipeSnapshot>) -> Result<bool, String> {
    let Some(recipe) = recipe else {
        return Ok(false);
    };
    apply_recipe(cwd, recipe).map(|()| true).map_err(|error| {
        format!("could not write the agent recipe before the session started: {error}")
    })
}

/// The bounded statement a one-command send adds to its thread. It comes from
/// the driver declaration, so a resumable driver, an unobserved driver, and a
/// disabled persistent process each say their own reason instead of sharing a
/// guessed claim.
pub fn one_shot_notice(provider: &str, persistent_enabled: bool) -> Option<String> {
    let declared = declaration(provider)?;
    let notice = match declared.session_mode {
        Some(SessionMode::Persistent) if !persistent_enabled => format!(
            "Persistent sessions are off for {provider} in this process, so each send is a new command. The thread context is attached to every turn."
        ),
        Some(SessionMode::Persistent) => return None,
        Some(SessionMode::Resumable) => format!(
            "{provider} can continue a session with a provider-issued id, but this build does not pass one, so each send is a new command. The thread context is attached to every turn."
        ),
        Some(SessionMode::OneShot) => format!(
            "{provider} has no lasting session channel, so each send is a new command. The thread context is attached to every turn."
        ),
        None => format!(
            "The lasting session mode of {provider} could not be observed on this machine, so each send is a new command. The thread context is attached to every turn."
        ),
    };
    Some(bounded_notice(&notice))
}

/// Writes a client frame to the one-shot pipe when that pipe exists, and to
/// the lasting session otherwise. A persistent Grok process does not publish
/// its stdin on the live run.
pub fn write_session_frame(thread_id: &str, line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let stdin_arc = {
        let live = live_turns().lock().unwrap();
        live.by_thread
            .get(thread_id)
            .and_then(|run_id| live.runs.get(run_id))
            .and_then(|run| run.stdin.clone())
    };
    if let Some(stdin_mutex) = stdin_arc {
        if let Ok(mut stdin) = stdin_mutex.lock() {
            let payload = format!("{trimmed}\n");
            if stdin.write_all(payload.as_bytes()).is_ok() && stdin.flush().is_ok() {
                return true;
            }
        }
    }
    session_manager()
        .lock()
        .ok()
        .and_then(|mut manager| manager.write_frame(thread_id, trimmed).ok())
        .is_some()
}

pub const QUIET_TURN_NOTE_TEXT: &str =
    "The provider has not sent an update. Stop the turn if this stays quiet.";

pub fn prune_quiet_turn_note(thread_id: &str, run_id: Option<&str>) {
    let mut removed_ids = Vec::new();
    {
        let Ok(mut all_threads) = threads().lock() else {
            return;
        };
        if let Some(thread) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            if let Some(arr) = thread.get_mut("items").and_then(Value::as_array_mut) {
                arr.retain(|it| {
                    let is_quiet = it.get("kind").and_then(Value::as_str) == Some("note")
                        && it.get("text").and_then(Value::as_str) == Some(QUIET_TURN_NOTE_TEXT);
                    if is_quiet {
                        if let Some(id) = it.get("id").and_then(Value::as_str) {
                            if !id.is_empty() {
                                removed_ids.push(id.to_string());
                            }
                        }
                    }
                    !is_quiet
                });
                if !removed_ids.is_empty() {
                    touch(thread);
                }
            }
        }
    }
    if removed_ids.is_empty() {
        return;
    }
    if let Some(rid) = run_id.filter(|s| !s.trim().is_empty()) {
        if let Ok(mut live) = live_turns().lock() {
            if let Some(run) = live.runs.get_mut(rid) {
                for id in &removed_ids {
                    append_event(run, json!({ "kind": "remove", "itemId": id }), true);
                }
            }
        }
        live_cv().notify_all();
    }
    crate::persist::persist_async();
}

/// Chooses the handle to sync onto `thread["providerSessionId"]` during `pump_persistent_session`.
/// Prefers a confirmed `SessionRecord.resume_handle`, falling back once to `transport_resume_handle`
/// when `last_synced_handle` is empty so early `init` ids survive fallback stops without
/// re-clobbering mid-turn account-eviction clears.
pub(crate) fn resolve_pump_sync_handle<'a>(
    record_handle: Option<&'a str>,
    transport_handle: Option<&'a str>,
    last_synced_handle: Option<&str>,
) -> Option<&'a str> {
    let next = record_handle
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            if last_synced_handle.is_none() {
                transport_handle.map(str::trim).filter(|s| !s.is_empty())
            } else {
                None
            }
        })?;
    (last_synced_handle != Some(next)).then_some(next)
}

/// Persists advertised slash commands on the thread and emits a live turn event.
pub(crate) fn record_thread_available_commands(
    thread_id: &str,
    run_id: &str,
    commands: &[crate::chat::session::SlashCommandInfo],
) {
    crate::chat::threads::apply_thread_available_commands(thread_id, commands);
    let mut live = live_turns().lock().unwrap();
    if let Some(run) = live.runs.get_mut(run_id) {
        push_event(
            run,
            json!({
                "kind": "availableCommands",
                "commands": commands,
            }),
        );
    }
    drop(live);
    live_cv().notify_all();
}

fn wait_before_next_poll(thread_id: &str, had_events: bool) {
    let wait_timeout = Duration::from_millis(if had_events { 24 } else { 250 });
    if !crate::chat::session::wait_for_session_events_lockfree(
        session_manager(),
        thread_id,
        wait_timeout,
    ) {
        std::thread::sleep(Duration::from_millis(if had_events { 16 } else { 40 }));
    }
}

fn collect_in_flight_bg_cmds(thread_id: &str) -> (bool, std::collections::HashSet<String>) {
    let mut ids = std::collections::HashSet::new();
    let Ok(all) = threads().lock() else {
        return (false, ids);
    };
    if let Some(items) = all
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        .and_then(|t| t.get("items").and_then(Value::as_array))
    {
        for it in items {
            if it.get("status").and_then(Value::as_str) == Some("running") {
                if let Some(tid) = it
                    .get("text")
                    .and_then(Value::as_str)
                    .and_then(super::antigravity_fallback::extract_background_task_id)
                {
                    ids.insert(tid);
                }
            }
        }
    }
    (!ids.is_empty(), ids)
}

fn value_contains_str_matching<'a>(val: &'a Value, pred: &mut impl FnMut(&'a str)) {
    match val {
        Value::String(s) => pred(s),
        Value::Array(arr) => {
            for item in arr {
                value_contains_str_matching(item, pred);
            }
        }
        Value::Object(map) => {
            for v in map.values() {
                value_contains_str_matching(v, pred);
            }
        }
        _ => {}
    }
}

fn update_bg_cmd_from_activity(
    active_bg_task_ids: &mut std::collections::HashSet<String>,
    has_in_flight_bg_cmd: &mut bool,
    raw_trimmed: &str,
    val: &Value,
) {
    let has_start_marker =
        raw_trimmed.contains(super::antigravity_fallback::BACKGROUND_TASK_MARKER);
    let has_completion_marker = raw_trimmed.contains("finished with result:")
        || raw_trimmed.contains("canceled with result:")
        || raw_trimmed.contains("cancelled with result:")
        || raw_trimmed.contains("All your subagents and background tasks have been stopped")
        || raw_trimmed.contains("Status: DONE")
        || raw_trimmed.contains("Status: COMPLETED")
        || raw_trimmed.contains("Status: KILLED")
        || raw_trimmed.contains("Status: FAILED");
    if !has_start_marker && !has_completion_marker {
        return;
    }
    let mut cleared_any = false;
    let mut torndown = false;
    value_contains_str_matching(val, &mut |s| {
        if has_start_marker {
            if let Some(tid) = super::antigravity_fallback::extract_background_task_id(s) {
                active_bg_task_ids.insert(tid);
                *has_in_flight_bg_cmd = true;
            }
        }
        if has_completion_marker {
            match super::antigravity_fallback::classify_system_message(s) {
                super::antigravity_fallback::SystemMessageKind::TaskFinished { sender, .. }
                | super::antigravity_fallback::SystemMessageKind::TaskCanceled { sender, .. } => {
                    if active_bg_task_ids.remove(&sender) {
                        cleared_any = true;
                    }
                }
                super::antigravity_fallback::SystemMessageKind::SystemTeardown => {
                    active_bg_task_ids.clear();
                    torndown = true;
                }
                super::antigravity_fallback::SystemMessageKind::StillRunning { .. }
                | super::antigravity_fallback::SystemMessageKind::Other => {}
            }
            for (tid, is_running) in
                super::antigravity_fallback::extract_manage_task_status_updates(s)
            {
                if is_running {
                    active_bg_task_ids.insert(tid);
                    *has_in_flight_bg_cmd = true;
                } else if active_bg_task_ids.remove(&tid) {
                    cleared_any = true;
                }
            }
        }
    });
    if torndown || (cleared_any && active_bg_task_ids.is_empty()) {
        *has_in_flight_bg_cmd = false;
    }
}

#[allow(clippy::too_many_arguments)]
fn process_pump_activity_line(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    line: &str,
    is_ag_driver: bool,
    last_stdout_step_index: &mut Option<i64>,
    active_bg_task_ids: &mut std::collections::HashSet<String>,
    has_in_flight_bg_cmd: &mut bool,
) -> bool {
    let trimmed = line.trim();
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if let Some(step_idx) = val.pointer("/step_update/step_index").and_then(Value::as_i64) {
                *last_stdout_step_index =
                    Some(last_stdout_step_index.map_or(step_idx, |prev| prev.max(step_idx)));
            }
            if is_ag_driver {
                update_bg_cmd_from_activity(active_bg_task_ids, has_in_flight_bg_cmd, trimmed, &val);
            }
            return handle_stream_json_value(thread_id, run_id, assistant_id, trimmed, &val);
        }
    }
    handle_stream_json_line(thread_id, run_id, assistant_id, line)
}

/// Reads a lasting session's normalized events into the live chat run. The
/// pump stops at a completed turn, a provider exit, a failure, or a run the
/// user already finished.
pub fn pump_persistent_session(thread_id: String, run_id: String, assistant_id: String) {
    pump_persistent_session_with_permit(thread_id, run_id, assistant_id, None, None);
}

pub(crate) fn pump_persistent_session_with_permit(
    thread_id: String,
    run_id: String,
    assistant_id: String,
    expected_generation: Option<u64>,
    permit: Option<crate::chat::session::GovernorPermit>,
) {
    std::thread::spawn(move || {
        let _governor_permit = permit;
        let mut last_progress = Instant::now();
        let mut last_stdout_event = Instant::now();
        let mut last_transcript_probe = Instant::now();
        let mut quiet_noted = false;
        let mut last_stdout_step_index: Option<i64> = None;
        let mut recovery = super::antigravity_recovery::AntigravityRecoveryState::default();
        let mut turn_started_at_ms = live_turns()
            .lock()
            .ok()
            .and_then(|live| live.runs.get(&run_id).map(|run| run.started_at_ms))
            .unwrap_or_else(now_ms);
        let (driver_name, thread_session_id) = threads()
            .lock()
            .ok()
            .and_then(|all| {
                all.iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                    .map(|t| {
                        (
                            t.get("provider")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            t.get("providerSessionId")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string),
                        )
                    })
            })
            .unwrap_or_default();
        let mut last_synced_handle: Option<String> = thread_session_id.clone();
        let session_handle = session_manager()
            .lock()
            .ok()
            .and_then(|mgr| mgr.transport_resume_handle(&thread_id));
        let mut observed_conversation_id: Option<String> = session_handle.or(thread_session_id);
        let is_ag_driver = super::antigravity_fallback::is_antigravity_driver(&driver_name);
        let mut fallback = super::antigravity_fallback::TranscriptCatchupState::default();
        if is_ag_driver {
            if let Some(ref cid) = observed_conversation_id {
                fallback.baseline_step_index =
                    super::antigravity_fallback::read_baseline_max_step_for_session(cid);
            }
            fallback.baseline_initialized = true;
        }
        let (mut has_in_flight_bg_cmd, mut active_bg_task_ids) = if is_ag_driver {
            collect_in_flight_bg_cmds(&thread_id)
        } else {
            (false, std::collections::HashSet::new())
        };
        let mut liveness = super::session_liveness::PumpLivenessTracker::new(expected_generation);
        let mut had_events = false;
        loop {
            wait_before_next_poll(&thread_id, had_events);
            if super::session_liveness::is_run_closed_or_finished(&run_id) {
                return;
            }
            flush_pipeline_deltas(&thread_id, &run_id, &assistant_id);
            let (events, handle, transport_handle, liveness_meta) =
                super::session_liveness::extract_poll_parts(
                    crate::chat::session::poll_thread_state_lockfree(session_manager(), &thread_id),
                );
            had_events = !events.is_empty();
            if let Some(active_cid) = transport_handle
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if observed_conversation_id.as_deref() != Some(active_cid) {
                    observed_conversation_id = Some(active_cid.to_string());
                }
            }
            if events.is_empty() {
                let has_async_subagent = crate::chat::subagents::has_active_child_subagent(&thread_id);
                let stalled_long_enough =
                    last_stdout_event.elapsed() >= super::antigravity_fallback::STALL_PROBE_DELAY;
                // Legacy `agy --output-format stream-json` emits `step_update.step_index`, which
                // floors fallback projection cleanly. Live ACP (`agy acp --stdio`) does not emit
                // step indices, so polling transcript catchup while stdout is still active races
                // ahead of stdout and duplicates tool/subagent cards (`t_*` + `call_*`).
                let has_stream_json_steps = last_stdout_step_index.is_some();
                let should_poll_transcript_catchup = stalled_long_enough
                    || (has_stream_json_steps
                        && (has_in_flight_bg_cmd
                            || has_async_subagent
                            || fallback.has_open_async_work()));
                if is_ag_driver
                    && (should_poll_transcript_catchup || has_async_subagent)
                    && last_transcript_probe.elapsed() >= super::antigravity_fallback::STALL_PROBE_INTERVAL
                {
                    last_transcript_probe = Instant::now();
                    let prev_open_async = fallback.has_open_async_work();
                    let mut projected_updates = false;
                    if let Some(ref cid) = observed_conversation_id {
                        if should_poll_transcript_catchup {
                            let poll_res = super::antigravity_fallback::poll_transcript_catchup_for_session(
                                &thread_id,
                                &run_id,
                                &assistant_id,
                                cid,
                                turn_started_at_ms,
                                last_stdout_step_index,
                                &mut fallback,
                                false,
                            );
                            projected_updates = poll_res.projected_updates;
                            if poll_res.projected_updates {
                                last_progress = Instant::now();
                                if quiet_noted {
                                    prune_quiet_turn_note(&thread_id, Some(&run_id));
                                    quiet_noted = false;
                                }
                            }
                            if stalled_long_enough && !(has_async_subagent && matches!(poll_res.verdict, super::antigravity_fallback::TranscriptVerdict::Completed { .. })) {
                                if let Some((ok, err_msg)) = fallback.ready_to_settle(
                                    &poll_res.verdict,
                                    Instant::now(),
                                    last_stdout_event.elapsed(),
                                ) {
                                    let mut loop_state = super::antigravity_recovery::PersistentPumpLoopState {
                                        fallback: &mut fallback, recovery: &mut recovery,
                                        turn_started_at_ms: &mut turn_started_at_ms, last_stdout_step_index: &mut last_stdout_step_index,
                                        last_progress: &mut last_progress, last_stdout_event: &mut last_stdout_event,
                                        last_transcript_probe: &mut last_transcript_probe, quiet_noted: &mut quiet_noted,
                                    };
                                    if super::antigravity_recovery::settle_or_recover_stalled_fallback(
                                        &thread_id, &run_id, &assistant_id, &driver_name, cid, ok, &err_msg, &mut loop_state,
                                    ).is_continue() {
                                        continue;
                                    }
                                    return;
                                }
                            }
                        } else if has_async_subagent {
                            super::antigravity_fallback::reconcile_subagents_with_session(
                                &thread_id,
                                &run_id,
                                cid,
                            );
                        }
                    }
                    let curr_open_async = fallback.has_open_async_work();
                    if has_in_flight_bg_cmd
                        || projected_updates
                        || curr_open_async != prev_open_async
                    {
                        let (next_bg, next_ids) = collect_in_flight_bg_cmds(&thread_id);
                        has_in_flight_bg_cmd = next_bg;
                        active_bg_task_ids = next_ids;
                    }
                }
                let has_open_fallback_async = fallback.has_open_async_work();
                let has_fresh_bg = (has_in_flight_bg_cmd || has_open_fallback_async)
                    && super::subagent_supervisor::has_fresh_bg_task_activity(observed_conversation_id.as_deref(), &active_bg_task_ids, last_stdout_event.elapsed(), super::antigravity_fallback::ACTIVE_PRIOR_TASK_LOG_WINDOW);
                if has_async_subagent || has_fresh_bg {
                    last_progress = Instant::now();
                    if quiet_noted {
                        prune_quiet_turn_note(&thread_id, Some(&run_id));
                        quiet_noted = false;
                    }
                } else if !quiet_noted && last_progress.elapsed() >= Duration::from_secs(20) {
                    emit_note_item(&thread_id, &run_id, QUIET_TURN_NOTE_TEXT);
                    quiet_noted = true;
                }
            } else {
                last_progress = Instant::now();
                last_stdout_event = Instant::now();
                if is_ag_driver
                    && events
                        .iter()
                        .any(|e| matches!(e.kind.as_str(), "text" | "activity"))
                {
                    fallback.note_live_stdout_activity(now_ms());
                }
                if quiet_noted {
                    prune_quiet_turn_note(&thread_id, Some(&run_id));
                    quiet_noted = false;
                }
            }
            if let Some(h) = resolve_pump_sync_handle(
                handle.as_deref(),
                transport_handle.as_deref(),
                last_synced_handle.as_deref(),
            ) {
                sync_thread_provider_session_id_for_provider(
                    &thread_id,
                    Some(&driver_name),
                    Some(h),
                );
                last_synced_handle = Some(h.to_string());
            }
            let mut outcome: Option<(bool, String)> = None;
            let mut exited_abruptly = false;
            let mut pending_notices: Vec<String> = Vec::new();
            for event in events {
                match event.kind.as_str() {
                    "text" => {
                        if let Some(text) = event.payload.get("text").and_then(Value::as_str) {
                            emit_deltas(&thread_id, &run_id, &assistant_id, text);
                        }
                    }
                    "notice" => {
                        if let Some(text) = event.payload.get("text").and_then(Value::as_str) {
                            pending_notices.push(text.to_string());
                        }
                    }
                    "activity" => {
                        if let Some(line) = event.payload.get("line").and_then(Value::as_str) {
                            process_pump_activity_line(
                                &thread_id,
                                &run_id,
                                &assistant_id,
                                line,
                                is_ag_driver,
                                &mut last_stdout_step_index,
                                &mut active_bg_task_ids,
                                &mut has_in_flight_bg_cmd,
                            );
                        }
                    }
                    "unhandledRequest" => {
                        if let Some(id) = event.payload.get("id").and_then(Value::as_str) {
                            let reply = crate::chat::persistent::unhandled_request_reply(id);
                            let _ = write_session_frame(&thread_id, &reply);
                            emit_note_item(
                                &thread_id,
                                &run_id,
                                "The provider asked for something this build does not handle. The request was declined so the turn can continue.",
                            );
                        }
                    }
                    "titleUpdated" => {
                        if let Some(title) = event.payload.get("title").and_then(Value::as_str) {
                            let _ = crate::chat::title_gen::apply_provider_title_if_eligible(
                                &thread_id, title,
                            );
                        }
                    }
                    "availableCommands" => {
                        if let Some(commands_val) = event.payload.get("commands") {
                            if let Ok(commands) = serde_json::from_value::<
                                Vec<crate::chat::session::SlashCommandInfo>,
                            >(commands_val.clone())
                            {
                                record_thread_available_commands(&thread_id, &run_id, &commands);
                            }
                        }
                    }
                    "turnCompleted" => outcome = Some((true, String::new())),
                    "turnFailed" => {
                        let reason = event
                            .payload
                            .get("reason")
                            .and_then(Value::as_str)
                            .unwrap_or("the provider reported that this turn failed");
                        outcome = Some((false, reason.to_string()));
                    }
                    "stopped" | "interrupted" => outcome = Some((true, String::new())),
                    "failed" => {
                        let reason = event
                            .payload
                            .get("reason")
                            .and_then(Value::as_str)
                            .unwrap_or("the provider session failed");
                        outcome = Some((false, reason.to_string()));
                    }
                    "exited" => {
                        if outcome.is_none() {
                            let code = event.payload.get("code").and_then(Value::as_i64);
                            let error = event
                                .payload
                                .get("error")
                                .and_then(Value::as_str)
                                .map(str::to_string);
                            let ok = error.is_none() && code.unwrap_or(0) == 0;
                            exited_abruptly = true;
                            outcome = Some((ok, error.unwrap_or_default()));
                        }
                    }
                    _ => {}
                }
            }
            if let Some(outcome) = outcome {
                let mut loop_state = super::antigravity_recovery::PersistentPumpLoopState {
                    fallback: &mut fallback, recovery: &mut recovery,
                    turn_started_at_ms: &mut turn_started_at_ms, last_stdout_step_index: &mut last_stdout_step_index,
                    last_progress: &mut last_progress, last_stdout_event: &mut last_stdout_event,
                    last_transcript_probe: &mut last_transcript_probe, quiet_noted: &mut quiet_noted,
                };
                if super::antigravity_recovery::settle_or_recover_persistent_outcome(
                    &thread_id, &run_id, &assistant_id, &driver_name, observed_conversation_id.as_deref(),
                    exited_abruptly, pending_notices, outcome, &mut loop_state,
                ).is_continue() {
                    liveness.reset_after_recovery();
                    continue;
                }
                return;
            }
            let mut loop_state = super::antigravity_recovery::PersistentPumpLoopState {
                fallback: &mut fallback, recovery: &mut recovery,
                turn_started_at_ms: &mut turn_started_at_ms, last_stdout_step_index: &mut last_stdout_step_index,
                last_progress: &mut last_progress, last_stdout_event: &mut last_stdout_event,
                last_transcript_probe: &mut last_transcript_probe, quiet_noted: &mut quiet_noted,
            };
            if super::session_liveness::check_and_settle_if_orphaned(
                &mut liveness, &liveness_meta, had_events, &thread_id, &run_id, &assistant_id,
                &driver_name, observed_conversation_id.as_deref(), pending_notices, &mut loop_state,
            ).is_break() {
                return;
            }
            if super::session_liveness::is_run_closed_or_finished(&run_id) {
                let handle = {
                    let manager = session_manager().lock().unwrap();
                    manager.status(&thread_id).and_then(|r| r.resume_handle.clone())
                };
                if let Some(h) = handle.as_deref() {
                    sync_thread_provider_session_id_for_provider(&thread_id, Some(&driver_name), Some(h));
                }
                return;
            }
        }
    });
}

/// Resolves an Antigravity persistent-session outcome batch, promoting spurious post-reply
/// stream-interruption errors to clean completion when the active transcript on disk already
/// settled cleanly in `Completed`, and dropping matching result-error notices.
#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve_antigravity_poll_outcome_in_dir(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    driver_name: &str,
    logs_dir: Option<&Path>,
    session_id: Option<&str>,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    fallback: &mut super::antigravity_fallback::TranscriptCatchupState,
    exited_abruptly: bool,
    pending_notices: Vec<String>,
    outcome: (bool, String),
) -> (bool, String) {
    let (mut ok, mut error) = outcome;
    if super::antigravity_fallback::is_antigravity_driver(driver_name) {
        if let Some(dir) = logs_dir {
            let live_assistant_empty = super::antigravity_planner_error::reconcile_live_turn_planner_error_in_dir(
                thread_id, run_id, dir, fallback.baseline_step_index,
                turn_started_at_ms, last_stdout_step_index, &mut ok, &mut error,
            );
            let spurious_interruption = !ok
                && super::antigravity_fallback::is_transient_stream_interruption(&error)
                && super::antigravity_fallback::verify_completed_turn_on_disk_in_dir(
                    dir,
                    fallback.baseline_step_index,
                    turn_started_at_ms,
                    last_stdout_step_index,
                )
                .is_some();
            if spurious_interruption {
                chat_log(&format!(
                    "pump_persistent_session: promoting spurious post-reply interruption to ok=true for thread={}",
                    thread_id
                ));
                ok = true;
                error.clear();
            }
            let has_open_bg_tool = threads()
                .lock()
                .ok()
                .and_then(|all| {
                    all.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                        .and_then(|t| t.get("items").and_then(Value::as_array))
                        .map(|items| {
                            items.iter().any(|it| {
                                it.get("status").and_then(Value::as_str) == Some("running")
                                    && it
                                        .get("text")
                                        .and_then(Value::as_str)
                                        .and_then(
                                            super::antigravity_fallback::extract_background_task_id,
                                        )
                                        .is_some()
                            })
                        })
                })
                .unwrap_or(false);
            let needs_exit_catchup = fallback.catchup_activated
                || exited_abruptly
                || has_open_bg_tool
                || fallback.has_open_async_work()
                || (ok && live_assistant_empty);
            if needs_exit_catchup {
                let _ = super::antigravity_fallback::poll_transcript_catchup_in_dir(
                    thread_id,
                    run_id,
                    assistant_id,
                    session_id,
                    dir,
                    turn_started_at_ms,
                    last_stdout_step_index,
                    fallback,
                    true,
                );
            }
        }
        if let Some(cid) = session_id {
            super::antigravity_fallback::reconcile_subagents_with_session(thread_id, run_id, cid);
        }
    }
    for notice in pending_notices {
        if ok
            && super::antigravity_fallback::is_antigravity_driver(driver_name)
            && super::antigravity_fallback::is_spurious_antigravity_result_notice(&notice)
        {
            continue;
        }
        emit_notice_item(thread_id, run_id, &notice);
    }
    (ok, error)
}

/// Finalizes one persistent-session turn outcome, syncing any resume handle and retiring
/// broken transport sessions after connection failures so the next turn respawns cleanly.
pub(crate) fn settle_persistent_turn_outcome(thread_id: &str, run_id: &str, ok: bool, error: &str) {
    let (driver, handle) = {
        let manager = session_manager().lock().unwrap();
        manager
            .status(thread_id)
            .map(|r| (Some(r.driver.clone()), r.resume_handle.clone()))
            .unwrap_or((None, None))
    };
    if let Some(h) = handle.as_deref() {
        sync_thread_provider_session_id_for_provider(thread_id, driver.as_deref(), Some(h));
    }
    if !ok {
        if crate::chat::runtime::post_reply::is_connection_failure(error) {
            if let Ok(mut manager) = session_manager().lock() {
                let _ = manager.stop(thread_id);
            }
        }
        let provider = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
            .and_then(|t| t.get("provider").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();
        let projected =
            crate::chat::normalize::project_process_failure(Some(1), error, &provider, &[]);
        if let Some(failure) = projected.failure {
            record_turn_failure(thread_id, &failure);
            finish_run(run_id, false, false, "");
            return;
        }
    }
    finish_run(run_id, ok, false, error);
}

/// Best-effort hidden ref before the provider starts. A miss does not fail the turn.
pub fn remember_turn_checkpoint(thread: &mut Value, thread_id: &str, run_id: &str) {
    let Some(ref_name) =
        crate::chat::checkpoints::ensure_turn_checkpoint_for_run(thread, thread_id, run_id)
    else {
        return;
    };
    let run_checkpoints_val = thread.get("runCheckpoints").cloned();
    let found = threads()
        .lock()
        .unwrap()
        .iter()
        .any(|item| item.get("id").and_then(|v| v.as_str()) == Some(thread_id));
    if found {
        set_thread_field(thread_id, "checkpointRef", json!(ref_name.clone()));
        if let Some(rc) = run_checkpoints_val {
            set_thread_field(thread_id, "runCheckpoints", rc);
        }
        if let Some(stored) = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            if let Some(revision) = stored.get("revision").cloned() {
                thread["revision"] = revision;
            }
            if let Some(updated) = stored.get("updatedAtUnixMs").cloned() {
                thread["updatedAtUnixMs"] = updated;
            }
        }
    } else {
        touch(thread);
        replace_thread(thread);
    }
    chat_log(&format!(
        "checkpoint: thread={thread_id} run={run_id} ref={ref_name}"
    ));
}

pub fn start_turn(
    thread_id: &str,
    profile_id: Option<&str>,
    prompt: &str,
    attachments: Vec<Value>,
    routine_id: Option<&str>,
) -> Value {
    start_turn_with_binding(thread_id, profile_id, prompt, attachments, routine_id, None)
}

pub fn start_turn_with_binding(
    thread_id: &str,
    profile_id: Option<&str>,
    prompt: &str,
    attachments: Vec<Value>,
    routine_id: Option<&str>,
    binding: Option<&SendBinding>,
) -> Value {
    start_turn_with_display_prompt(
        thread_id,
        profile_id,
        prompt,
        None,
        attachments,
        routine_id,
        binding,
    )
}

fn sanitize_client_user_item_id(
    candidate: Option<&str>,
    existing_items: Option<&[Value]>,
) -> Option<String> {
    let trimmed = candidate?.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    if let Some(items) = existing_items {
        if items
            .iter()
            .any(|item| item.get("id").and_then(|v| v.as_str()) == Some(trimmed))
        {
            return None;
        }
    }
    Some(trimmed.to_string())
}

pub fn start_turn_with_display_prompt(
    thread_id: &str,
    profile_id: Option<&str>,
    prompt: &str,
    display_prompt: Option<&str>,
    attachments: Vec<Value>,
    routine_id: Option<&str>,
    binding: Option<&SendBinding>,
) -> Value {
    start_turn_with_display_prompt_and_user_id(
        thread_id,
        profile_id,
        prompt,
        display_prompt,
        attachments,
        routine_id,
        binding,
        None,
    )
}

pub fn start_turn_with_display_prompt_and_user_id(
    thread_id: &str,
    profile_id: Option<&str>,
    prompt: &str,
    display_prompt: Option<&str>,
    attachments: Vec<Value>,
    routine_id: Option<&str>,
    binding: Option<&SendBinding>,
    user_item_id: Option<&str>,
) -> Value {
    start_turn_with_display_prompt_inner(
        thread_id,
        profile_id,
        prompt,
        display_prompt,
        attachments,
        routine_id,
        binding,
        user_item_id,
        None,
    )
}

pub fn start_turn_with_display_prompt_and_meta(
    thread_id: &str,
    profile_id: Option<&str>,
    prompt: &str,
    display_prompt: Option<&str>,
    attachments: Vec<Value>,
    routine_id: Option<&str>,
    binding: Option<&SendBinding>,
    user_item_meta: Option<Value>,
) -> Value {
    start_turn_with_display_prompt_inner(thread_id, profile_id, prompt, display_prompt, attachments, routine_id, binding, None, user_item_meta)
}

fn start_turn_with_display_prompt_inner(
    thread_id: &str,
    profile_id: Option<&str>,
    prompt: &str,
    display_prompt: Option<&str>,
    attachments: Vec<Value>,
    routine_id: Option<&str>,
    binding: Option<&SendBinding>,
    user_item_id: Option<&str>,
    user_item_meta: Option<Value>,
) -> Value {
    if let Some(q) = super::compaction_queue::try_queue_behind_active_compaction(thread_id, profile_id, prompt, display_prompt, &attachments, routine_id, binding) { return q; }
    let mut thread = load_thread(thread_id, profile_id, "Chat");
    let mut corrected_provider: Option<String> = None;
    if let Some(profile_id) = profile_id {
        thread["profileId"] = json!(profile_id);
        let cur_prov = thread.get("provider").and_then(|v| v.as_str()).unwrap_or("");
        if cur_prov == "claude" || cur_prov.is_empty() {
            let ag_list = crate::persist::agents().lock().unwrap();
            if let Some(ag) = ag_list.iter().find(|a| a.id == profile_id) {
                if ag.engine != "claude" && ag.engine != "claude-code" {
                    let corrected =
                        crate::chat::models::canonical_thread_provider_id(ag.engine.as_str())
                            .unwrap_or("antigravity");
                    thread["provider"] = json!(corrected);
                    corrected_provider = Some(corrected.to_string());
                }
            }
        }
    }
    crate::dispatch_wire::protocol::clear_thread_killed(thread_id);
    let run_id = Uuid::new_v4().to_string();
    chat_log(&format!(
        "start_turn: thread={}, run={}, provider={}, prompt_chars={}",
        thread_id,
        run_id,
        thread.get("provider").and_then(|v| v.as_str()).unwrap_or(""),
        prompt.len()
    ));
    let existing_items = thread.get("items").and_then(|v| v.as_array()).map(|v| v.as_slice());
    let user_id = sanitize_client_user_item_id(user_item_id, existing_items)
        .unwrap_or_else(|| format!("u{}", Uuid::new_v4().simple()));
    let assistant_id = format!("a{}", Uuid::new_v4().simple());
    let base_provider_prompt = crate::chat::format_prompt_with_attachments(prompt, &attachments);
    let provider_prompt = if is_internal_dispatch_prompt(prompt)
        || (attachments.is_empty() && super::compact_prompt::is_bare_compaction_command(prompt))
    {
        base_provider_prompt
    } else {
        append_active_subagents_context(&thread, &base_provider_prompt)
    };
    let visible_text = display_prompt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(prompt);
    let mut user_item = chat_item(&user_id, "user", visible_text, false);
    if visible_text != prompt { user_item["promptExpanded"] = json!(true); }
    if is_internal_dispatch_prompt(prompt) { user_item["internalDispatch"] = json!(true); }
    let compaction_divider_item = super::context_pipeline::prepare_turn_compaction(
        thread_id, &run_id, prompt, &attachments, is_internal_dispatch_prompt(prompt), &thread, &mut user_item, user_item_meta.as_ref(),
    );
    if let Some(Value::Object(meta_map)) = user_item_meta {
        if let Some(obj) = user_item.as_object_mut() { for (k, v) in meta_map { obj.insert(k, v); } }
    }
    if !attachments.is_empty() { user_item["attachments"] = Value::Array(attachments); }
    let assistant_item = chat_item(&assistant_id, "assistant", "", true);
    // Commit running status + user/assistant items + provisional title in one atomic lock
    // so concurrent load_chat_thread calls never observe status="running" with empty items.
    {
        let mut items = threads().lock().unwrap();
        let stored = if let Some(slot) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            slot
        } else {
            items.push(thread.clone());
            items.last_mut().expect("pushed thread")
        };
        if let Some(profile_id) = profile_id {
            stored["profileId"] = json!(profile_id);
        }
        if let Some(ref provider) = corrected_provider {
            stored["provider"] = json!(provider);
        }
        if let Some(obj) = stored.as_object_mut() {
            obj.remove("turnFailure");
        }
        stored["status"] = json!("running");
        if !super::context_pipeline::is_background_compaction_divider(compaction_divider_item.as_ref()) {
            stored["unread"] = json!(false);
        }
        upsert_item(stored, &user_item);
        if let Some(ref cmp_item) = compaction_divider_item { upsert_item(stored, cmp_item); }
        upsert_item(stored, &assistant_item);
        apply_derived_title_if_needed(stored, "provisional", false);
        touch(stored);
        thread = stored.clone();
    }
    let revision = thread
        .get("revision")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut run = TurnRun {
        revision,
        events: Vec::new(),
        next_sequence: 0,
        assistant_id: assistant_id.clone(),
        assistant_text: String::new(),
        child: None,
        stdin: None,
        closing: false,
        finished: false,
        started_at_ms: now_ms(),
        finished_at_ms: None,
        routine_id: routine_id.map(|id| id.to_string()),
        delivered_through: 0,
        file_baselines: std::collections::HashMap::new(),
    };
    push_event(&mut run, json!({ "kind": "status", "status": "running" }));
    push_event(&mut run, json!({ "kind": "upsert", "item": user_item }));
    if let Some(cmp_item) = compaction_divider_item { push_event(&mut run, json!({ "kind": "upsert", "item": cmp_item })); }
    push_event(&mut run, json!({ "kind": "upsert", "item": assistant_item }));
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(thread_id.to_string(), run_id.clone());
        live.runs.insert(run_id.clone(), run);
    }
    persist();
    crate::dispatch_wire::on_thread_started(thread_id);
    crate::background_tasks::on_thread_state_changed(thread_id);
    launch_provider(thread_id.to_string(), run_id.clone(), &thread, &provider_prompt, binding);
    json!({
        "schemaVersion": 1,
        "runId": run_id,
        "thread": thread
    })
}

pub fn push_event(run: &mut TurnRun, event: Value) {
    append_event(run, event, false);
}

fn compact_delivered(run: &mut TurnRun) {
    if run.delivered_through == 0 || run.events.len() < 400 {
        return;
    }
    let delivered = run.delivered_through;
    run.events.retain(|event| {
        event
            .get("sequence")
            .and_then(|value| value.as_u64())
            .unwrap_or(0)
            > delivered
    });
}

pub fn append_event(run: &mut TurnRun, mut event: Value, force: bool) {
    if run.finished {
        return;
    }
    compact_delivered(run);
    // Undelivered events stay. Dropping them is what made a live turn look frozen.
    if !force && run.events.len() >= 2_000 {
        return;
    }
    run.next_sequence += 1;
    event["sequence"] = json!(run.next_sequence);
    run.events.push(event);
}

pub fn read_turn_updates(run_id: &str, after_sequence: u64, wait_ms: u64) -> Value {
    let wait = wait_ms.min(1000);
    let deadline = Instant::now() + Duration::from_millis(wait);
    loop {
        let mut live = live_turns().lock().unwrap();
        prune_stale_runs(&mut live);
        let (events, revision, finished, has_more, resync_required) = match live.runs.get_mut(run_id) {
            Some(run) => {
                let first_seq = run
                    .events
                    .first()
                    .and_then(|event| event.get("sequence"))
                    .and_then(|v| v.as_u64());
                let compacted_gap = match first_seq {
                    Some(first) => first > after_sequence + 1,
                    None => run.next_sequence > after_sequence,
                };
                let mut events: Vec<Value> = run
                    .events
                    .iter()
                    .filter(|event| event.get("sequence").and_then(|v| v.as_u64()).unwrap_or(0) > after_sequence)
                    .take(33)
                    .cloned()
                    .collect();
                let has_more = events.len() > 32;
                if has_more {
                    events.truncate(32);
                }
                if let Some(next) = events
                    .last()
                    .and_then(|event| event.get("sequence"))
                    .and_then(|value| value.as_u64())
                {
                    if next > run.delivered_through {
                        run.delivered_through = next;
                    }
                }
                (events, run.revision.clone(), run.finished && !has_more, has_more, compacted_gap)
            }
            None => (Vec::new(), format!("{:064x}", 1), true, false, true),
        };
        if !events.is_empty() || finished || resync_required || Instant::now() >= deadline {
            let next = events
                .last()
                .and_then(|event| event.get("sequence"))
                .and_then(|v| v.as_u64())
                .unwrap_or(after_sequence);
            return json!({
                "schemaVersion": 1,
                "runId": run_id,
                "revision": revision,
                "afterSequence": after_sequence,
                "nextSequence": next,
                "events": events,
                "hasMore": has_more,
                "resyncRequired": resync_required,
                "finished": finished
            });
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        let (_guard, _) = live_cv().wait_timeout(live, remaining).unwrap();
    }
}

pub fn is_turn_running(thread_id: &str) -> bool {
    let Ok(live) = live_turns().lock() else {
        return false;
    };
    live.by_thread
        .get(thread_id)
        .and_then(|run_id| live.runs.get(run_id))
        .map(|run| !run.finished && !run.closing)
        .unwrap_or(false)
}

fn cancel_active_child_threads(parent_thread_id: &str) {
    let (subagent_targets, swarm_child_ids) = {
        let all = threads().lock().unwrap();
        let Some(parent) = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_thread_id))
        else {
            return;
        };
        let mut seen_cids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut sub_ids: Vec<String> = Vec::new();
        if let Some(runs) = parent.get("subagentRuns").and_then(Value::as_array) {
            for run in runs {
                let status = run.get("status").and_then(Value::as_str).unwrap_or("running");
                let terminal = matches!(
                    status,
                    "completed"
                        | "failed"
                        | "killed"
                        | "cancelled"
                        | "canceled"
                        | "stopped"
                        | "interrupted"
                );
                if terminal {
                    continue;
                }
                let Some(cid) = run
                    .get("childThreadId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != parent_thread_id)
                else {
                    continue;
                };
                if seen_cids.insert(cid.to_string()) {
                    let target = run
                        .get("subagentId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(cid);
                    sub_ids.push(target.to_string());
                }
            }
        }
        let mut swarm_cids: Vec<String> = Vec::new();
        if let Some(members) = parent
            .pointer("/swarmState/members")
            .and_then(Value::as_array)
        {
            for member in members {
                let state = member.get("state").and_then(Value::as_str).unwrap_or("");
                if !matches!(state, "working" | "waiting") {
                    continue;
                }
                if let Some(cid) = member
                    .get("childThreadId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != parent_thread_id)
                {
                    if seen_cids.insert(cid.to_string()) {
                        swarm_cids.push(cid.to_string());
                    }
                }
            }
        }
        (sub_ids, swarm_cids)
    };
    for sid in subagent_targets {
        let _ = crate::chat::subagents::cancel_subagent_thread(parent_thread_id, &sid);
    }
    for cid in swarm_child_ids {
        cancel_turn(&cid);
    }
}

pub(crate) const ACTIVE_SUBAGENTS_MARKER: &str = "\n\n[Active Background Subagents]\n";

fn is_terminal_subagent_status(status: &str) -> bool {
    matches!(
        status,
        "completed"
            | "failed"
            | "killed"
            | "cancelled"
            | "canceled"
            | "stopped"
            | "interrupted"
    )
}

pub(crate) fn append_active_subagents_context(thread: &Value, provider_prompt: &str) -> String {
    let parent_thread_id = thread.get("id").and_then(Value::as_str).unwrap_or("");
    let mut seen_cids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut lines: Vec<String> = Vec::new();

    if let Some(runs) = thread.get("subagentRuns").and_then(Value::as_array) {
        for run in runs {
            let status = run.get("status").and_then(Value::as_str).unwrap_or("running");
            if is_terminal_subagent_status(status) {
                continue;
            }
            if run
                .get("swarmMemberName")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
            {
                continue;
            }
            let Some(cid) = run
                .get("childThreadId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != parent_thread_id)
            else {
                continue;
            };
            if !seen_cids.insert(cid.to_string()) {
                continue;
            }
            let role = run
                .get("role")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Subagent");
            let provider = run
                .get("provider")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let model = run
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            let mut meta = vec![format!("role: {role}"), format!("status: {status}")];
            match (provider, model) {
                (Some(p), Some(m)) => meta.push(format!("model: {p}/{m}")),
                (Some(p), None) => meta.push(format!("provider: {p}")),
                (None, Some(m)) => meta.push(format!("model: {m}")),
                (None, None) => {}
            }
            lines.push(format!("- thread:{cid} ({})", meta.join(", ")));
        }
    }

    if lines.is_empty() {
        return provider_prompt.to_string();
    }

    format!(
        "{provider_prompt}{ACTIVE_SUBAGENTS_MARKER}The following background subagents in this conversation are still running and were NOT cancelled:\n{}\nKeep them running unless the user's message explicitly asks to stop or cancel them. You can wait for their results (`kite_subagent_wait`), send them updated instructions (`kite_subagent_send`), read their progress (`kite_subagent_read`), or stop a stalled/unneeded worker (`kite_subagent_stop`).",
        lines.join("\n")
    )
}

pub(crate) fn strip_active_subagents_context(prompt: &str) -> &str {
    prompt
        .split_once(ACTIVE_SUBAGENTS_MARKER)
        .map(|(head, _)| head)
        .unwrap_or(prompt)
}

pub fn cancel_turn(thread_id: &str) {
    cancel_turn_with_options(thread_id, false);
}

pub fn cancel_turn_with_options(thread_id: &str, preserve_children: bool) {
    super::pipeline::clear_acp_approval_wire(thread_id);
    super::pipeline::clear_session_auto_approved(thread_id);
    chat_log(&format!(
        "cancel_turn: requested for thread={}, preserve_children={}",
        thread_id, preserve_children
    ));
    enum CancelRunState {
        Active(String),
        Closing,
        MissingOrFinished,
    }
    let run_state = {
        let live = live_turns().lock().unwrap();
        match live
            .by_thread
            .get(thread_id)
            .and_then(|rid| live.runs.get(rid).map(|run| (rid.clone(), run.closing, run.finished)))
        {
            Some((_, true, false)) => CancelRunState::Closing,
            Some((rid, false, false)) => CancelRunState::Active(rid),
            _ => CancelRunState::MissingOrFinished,
        }
    };
    let run_id = match run_state {
        CancelRunState::Closing => return,
        CancelRunState::Active(rid) => rid,
        CancelRunState::MissingOrFinished => {
            chat_log(&format!("cancel_turn: no live run for thread={}", thread_id));
            if preserve_children {
                crate::dispatch_wire::restore_parent_notices_for_active_children(thread_id);
            }
            if let Ok(mut manager) = session_manager().lock() {
                let _ = manager.interrupt(thread_id);
            }
            if !preserve_children {
                cancel_active_child_threads(thread_id);
            }
            let mut changed = false;
            let _ = crate::persist::hydrate_thread(thread_id);
            {
                let mut items = threads().lock().unwrap();
                if let Some(stored) = items
                    .iter_mut()
                    .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
                {
                    let healed = if preserve_children {
                        super::settle::heal_orphaned_thread_with_children(stored, true, false, false)
                    } else {
                        super::settle::heal_orphaned_running_thread(stored, true)
                    };
                    if healed {
                        touch(stored);
                        changed = true;
                    } else if apply_derived_title_if_needed(stored, "generated", true) {
                        changed = true;
                    }
                }
            }
            if changed {
                persist();
            }
            return;
        }
    };
    if preserve_children {
        crate::dispatch_wire::restore_parent_notices_for_active_children(thread_id);
    }
    let child = {
        let live = live_turns().lock().unwrap();
        live.runs.get(&run_id).and_then(|run| run.child.clone())
    };
    if let Some(child) = child {
        if let Ok(mut child) = child.lock() {
            let _ = child.kill();
        }
    }
    // A lasting session owns its own process, so the live-run handle is not
    // enough to stop it. Multiplexed ACP sessions cancel in-place without tearing
    // down the warm session handle.
    let _ = crate::chat::session::interrupt_or_stop_lockfree(session_manager(), thread_id);
    if !preserve_children {
        cancel_active_child_threads(thread_id);
    }
    finish_run_with_options(&run_id, false, true, "Stopped.", preserve_children);
}

fn prepend_tagged_context(ctx: Option<&str>, marker: &str, text: String) -> String {
    if let Some(block) = ctx.map(str::trim).filter(|s| !s.is_empty()) {
        if !text.contains(marker) {
            if text.is_empty() {
                return block.to_string();
            }
            return format!("{block}\n\n{text}");
        }
    }
    text
}

fn prepend_remote_transfer_context(transfer_ctx: Option<&str>, text: String) -> String {
    prepend_tagged_context(transfer_ctx, "<remote_transfer_context>", text)
}

fn prepend_primary_host_context(primary_ctx: Option<&str>, text: String) -> String {
    prepend_tagged_context(primary_ctx, "<primary_host_context>", text)
}

fn apply_thread_context_prefixes(
    primary_ctx: Option<&str>,
    transfer_ctx: Option<&str>,
    text: String,
) -> String {
    let with_primary = prepend_primary_host_context(primary_ctx, text);
    prepend_remote_transfer_context(transfer_ctx, with_primary)
}

pub fn assemble_thread_context(thread: &Value, current_prompt: &str) -> String {
    let roaming_dir = crate::persist::roaming_app_dir();
    assemble_thread_context_with_roaming_dir(thread, current_prompt, &roaming_dir)
}

pub(crate) fn assemble_thread_context_with_roaming_dir(
    thread: &Value,
    current_prompt: &str,
    roaming_dir: &Path,
) -> String {
    assemble_thread_context_with_engine(thread, current_prompt, roaming_dir, None)
}

pub(crate) fn assemble_thread_context_with_engine(
    thread: &Value,
    current_prompt: &str,
    roaming_dir: &Path,
    engine_override: Option<&kite_ctx::ContextEngine>,
) -> String {
    let transfer_ctx = super::thread_compaction_ipc::merge_transfer_and_checkpoint(crate::remote::thread_transfer::format_remote_transfer_context_block(thread), thread);
    let primary_ctx = if crate::remote::context_mirror::primary_context_mirror_exists(roaming_dir) {
        let is_argos = thread
            .get("profileId")
            .and_then(Value::as_str)
            .is_some_and(|id| id.trim() == crate::persist::ARGOS_PRIMARY_AGENT_ID);
        if is_argos {
            crate::remote::context_mirror::format_argos_primary_context_block_at(roaming_dir, &[])
        } else {
            crate::remote::context_mirror::format_thread_primary_context_block_at(
                roaming_dir,
                thread,
            )
        }
    } else {
        None
    };
    let Some(all_items) = thread.get("items").and_then(|v| v.as_array()) else {
        return apply_thread_context_prefixes(
            primary_ctx.as_deref(),
            transfer_ctx.as_deref(),
            current_prompt.to_string(),
        );
    };
    let reset_idx = thread
        .get("contextResetItemCount")
        .and_then(|v| v.as_u64())
        .map(|n| (n as usize).min(all_items.len()))
        .unwrap_or(0);
    let items = &all_items[reset_idx..];
    let normalized_current = strip_active_subagents_context(current_prompt);

    let mut past_items: Vec<&Value> = items
        .iter()
        .filter(|it| {
            let streaming = it.get("streaming").and_then(|v| v.as_bool()).unwrap_or(false);
            let text = it.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let has_attachments = it
                .get("attachments")
                .and_then(|v| v.as_array())
                .is_some_and(|arr| !arr.is_empty());
            !streaming && (!text.trim().is_empty() || has_attachments)
        })
        .collect();

    if let Some(last) = past_items.last() {
        if last.get("kind").and_then(|v| v.as_str()) == Some("user") {
            let last_text = last.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let last_atts = last
                .get("attachments")
                .and_then(|v| v.as_array())
                .map(|a| a.as_slice())
                .unwrap_or(&[]);
            let prompt_expanded = last
                .get("promptExpanded")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let stripped_last = strip_swarm_command_prefix(last_text);
            let has_work_item_answer = last.get("workItemAnswer").is_some_and(Value::is_object);
            let is_expanded_match = prompt_expanded
                && ((!stripped_last.is_empty() && normalized_current.contains(stripped_last))
                    || normalized_current.starts_with("[Kite Cross-Provider Swarm Mode]")
                    || normalized_current.contains("[Specialist routing:")
                    || (has_work_item_answer
                        && normalized_current.starts_with("[Work Item Answered]")));
            if last_text == normalized_current
                || crate::chat::format_prompt_with_attachments(last_text, last_atts) == normalized_current
                || is_expanded_match
            {
                past_items.pop();
            }
        }
    }

    if past_items.is_empty() {
        return apply_thread_context_prefixes(
            primary_ctx.as_deref(),
            transfer_ctx.as_deref(),
            current_prompt.to_string(),
        );
    }

    let session_id = thread
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("thread");
    let provider_name = thread
        .get("provider")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("local");
    let agent_name = thread
        .get("subagentRole")
        .or_else(|| thread.get("swarmMemberName"))
        .or_else(|| thread.get("agentRole"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if provider_name != "local" {
            provider_name
        } else {
            "thread"
        });
    let model_name = thread
        .get("model")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("unknown");

    let browser_tool_count = past_items
        .iter()
        .filter(|it| is_browser_tool_item(it))
        .count();
    let is_browser_thread = agent_name.eq_ignore_ascii_case("browser")
        || agent_name.eq_ignore_ascii_case("android")
        || browser_tool_count >= 2;
    let idle_secs = compute_thread_idle_secs(thread, &past_items);
    let ttl_secs = kite_ctx::CacheEconomics::for_provider(provider_name).ttl_secs as u64;
    let is_cold_cache = idle_secs > 0 && ttl_secs > 0 && idle_secs >= ttl_secs;

    let ctx_disabled = std::env::var("KITE_CTX_DISABLED").ok().as_deref() == Some("1");
    let needs_engine = !ctx_disabled && !past_items.is_empty();
    let ctx_engine_owned = (needs_engine && engine_override.is_none())
        .then(|| {
            if cfg!(test) && std::env::var_os(kite_ctx::ENV_DB_PATH).is_none() {
                kite_ctx::ContextEngine::open_in_memory()
                    .ok()
                    .map(std::sync::Arc::new)
            } else {
                crate::context_monitor::shared_context_engine().ok()
            }
        })
        .flatten();
    let ctx_engine: Option<&kite_ctx::ContextEngine> =
        engine_override.or(ctx_engine_owned.as_deref());

    let (window_cap, window_batch) = if is_browser_thread { (10, 4) } else { (14, 6) };
    let planned_window_start = if !past_items.is_empty() {
        if let Some(ref eng) = ctx_engine {
            let item_hashes: Vec<String> = past_items
                .iter()
                .map(|it| {
                    let id = it.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let kind = it.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let text = it.get("text").and_then(|v| v.as_str()).unwrap_or("");
                    kite_ctx::sha256_hex(&format!("{id}|{kind}|{text}"))
                })
                .collect();
            let plan = if is_browser_thread {
                eng.kv().plan_browser_window(
                    session_id,
                    provider_name,
                    &item_hashes,
                    window_cap,
                    window_batch,
                    idle_secs,
                )
            } else {
                eng.kv().plan_thread_window(
                    session_id,
                    provider_name,
                    &item_hashes,
                    window_cap,
                    window_batch,
                )
            };
            plan.map(|p| p.live_start_index).unwrap_or_else(|_| {
                if past_items.len() > window_cap {
                    past_items.len() - window_cap
                } else {
                    0
                }
            })
        } else if past_items.len() > window_cap {
            past_items.len() - window_cap
        } else {
            0
        }
    } else {
        0
    };
    // Consult `KvAligner::evaluate_net_cost` before mutating a hot KV prefix mid-batch:
    // if the cache invalidation penalty exceeds multi-turn savings while below the hard
    // batch-advance threshold (`window_cap + window_batch`), preserve the prefix intact.
    let window_start = if planned_window_start > 0
        && planned_window_start < past_items.len()
        && !is_cold_cache
        && !is_browser_thread
        && past_items.len() < window_cap + window_batch
    {
        let delta_tokens: usize = past_items[..planned_window_start]
            .iter()
            .map(|it| kite_ctx::estimate_tokens(it.get("text").and_then(|v| v.as_str()).unwrap_or("")))
            .sum();
        let suffix_tokens: usize = past_items[planned_window_start..]
            .iter()
            .map(|it| kite_ctx::estimate_tokens(it.get("text").and_then(|v| v.as_str()).unwrap_or("")))
            .sum();
        let decision = kite_ctx::evaluate_net_cost(
            provider_name,
            delta_tokens,
            suffix_tokens,
            6,
            idle_secs as f64,
        );
        if decision.allow_mutation {
            planned_window_start
        } else {
            0
        }
    } else {
        planned_window_start
    };
    let mut preserved_pinned_items: Vec<&Value> = Vec::new();
    let mut dropped_items: Vec<&Value> = Vec::new();
    if window_start > 0 && window_start < past_items.len() {
        let mut first_user_preserved = false;
        for item in &past_items[..window_start] {
            let is_pinned = item.get("pinned").and_then(Value::as_bool) == Some(true);
            let is_user = item.get("kind").and_then(|v| v.as_str()) == Some("user");
            let has_text = !item
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .is_empty();
            let is_first_user = !first_user_preserved && is_user && has_text;
            if is_pinned || is_first_user {
                if is_user {
                    first_user_preserved = true;
                }
                preserved_pinned_items.push(*item);
            } else {
                dropped_items.push(*item);
            }
        }
        past_items = past_items[window_start..].to_vec();
    }

    let mut cold_superseded_indices = std::collections::HashSet::new();
    if is_browser_thread && is_cold_cache {
        let mut latest_by_surface: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        for (idx, item) in past_items.iter().enumerate() {
            if is_browser_snapshot_item(item) {
                let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
                latest_by_surface.insert(extract_browser_surface_key(text), idx);
            }
        }
        for (idx, item) in past_items.iter().enumerate() {
            if is_browser_snapshot_item(item) && idx + 2 < past_items.len() {
                let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
                let key = extract_browser_surface_key(text);
                if latest_by_surface.get(&key) != Some(&idx) {
                    cold_superseded_indices.insert(idx);
                }
            }
        }
    }

    let mut context_buffer = String::new();
    context_buffer.push_str("--- Previous Conversation History ---\n");
    if is_browser_thread && !dropped_items.is_empty() {
        if let Some(trail) = build_earlier_browser_trail(
            &dropped_items,
            ctx_engine,
            session_id,
            agent_name,
            provider_name,
            model_name,
        ) {
            context_buffer.push('\n');
            context_buffer.push_str(&trail);
        }
    }
    if !dropped_items.is_empty() {
        if let Some(rolling) = build_folded_rolling_thread_summary(
            thread,
            session_id,
            &dropped_items,
            &past_items,
            is_browser_thread,
            ctx_engine,
        ) {
            context_buffer.push('\n');
            context_buffer.push_str(&rolling);
            if !rolling.ends_with('\n') {
                context_buffer.push('\n');
            }
        }
    }
    if !preserved_pinned_items.is_empty() {
        context_buffer.push_str("\n[Pinned Earlier Context]\n");
        for item in preserved_pinned_items {
            append_thread_history_item(
                &mut context_buffer,
                item,
                false,
                ctx_engine,
                session_id,
                agent_name,
                provider_name,
                model_name,
            );
        }
    }

    for (idx, item) in past_items.into_iter().enumerate() {
        append_thread_history_item(
            &mut context_buffer,
            item,
            cold_superseded_indices.contains(&idx),
            ctx_engine,
            session_id,
            agent_name,
            provider_name,
            model_name,
        );
    }

    context_buffer.push_str("\n--- Current Request ---\n");
    context_buffer.push_str(current_prompt);
    apply_thread_context_prefixes(
        primary_ctx.as_deref(),
        transfer_ctx.as_deref(),
        context_buffer,
    )
}

const ROLLING_SUMMARY_HEADER: &str = "## Rolling Thread Summary (Compacted Earlier Turns)";
const ROLLING_SUMMARY_MAX_CHARS: usize = 2_400;
const ROLLING_SUMMARY_CACHE_CAPACITY: usize = 128;

#[derive(Default)]
struct RollingSummaryCache {
    order: std::collections::VecDeque<(String, usize)>,
    entries: std::collections::HashMap<(String, usize), (String, String)>,
}

fn rolling_summary_cache() -> &'static std::sync::Mutex<RollingSummaryCache> {
    static CELL: std::sync::OnceLock<std::sync::Mutex<RollingSummaryCache>> =
        std::sync::OnceLock::new();
    CELL.get_or_init(|| std::sync::Mutex::new(RollingSummaryCache::default()))
}

fn thread_view_latch_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, kite_ctx::ViewLatchState>> {
    static CELL: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, kite_ctx::ViewLatchState>>,
    > = std::sync::OnceLock::new();
    CELL.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn thread_item_to_fold_message(idx: usize, item: &Value) -> Option<kite_ctx::FoldMessage> {
    let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let raw_text = item.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
    if raw_text.is_empty() {
        return None;
    }
    let id = item
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("thread-item-{idx}"));
    let (role, content_type, tool_name) = match kind {
        "user" => (kite_ctx::FoldRole::User, kite_ctx::FoldContentType::Text, None),
        "assistant" => (
            kite_ctx::FoldRole::Assistant,
            kite_ctx::FoldContentType::Text,
            None,
        ),
        "tool" => (
            kite_ctx::FoldRole::Tool,
            kite_ctx::FoldContentType::ToolResult,
            item.get("toolName")
                .or_else(|| item.get("title"))
                .and_then(|v| v.as_str())
                .map(str::to_string),
        ),
        _ => (kite_ctx::FoldRole::System, kite_ctx::FoldContentType::Text, None),
    };
    Some(kite_ctx::FoldMessage {
        id,
        role,
        content_type,
        text: raw_text.to_string(),
        tool_name,
        tool_call_id: None,
    })
}

fn truncate_rolling_summary_to_budget(prefix: &str, body: &str) -> String {
    let mut rendered = format!("{prefix}{body}");
    if rendered.chars().count() > ROLLING_SUMMARY_MAX_CHARS {
        let prefix_chars = prefix.chars().count();
        let budget = ROLLING_SUMMARY_MAX_CHARS.saturating_sub(prefix_chars);
        let folded_body = if budget > 32 {
            let candidate = kite_ctx::truncate_utf8_head_tail(
                body,
                budget,
                kite_ctx::GENERAL_HEAD_RATIO,
                None,
            );
            if candidate.chars().count() <= budget {
                candidate
            } else {
                candidate.chars().take(budget).collect()
            }
        } else {
            body.chars().take(budget).collect()
        };
        rendered = format!("{prefix}{folded_body}");
        if rendered.chars().count() > ROLLING_SUMMARY_MAX_CHARS {
            rendered = rendered.chars().take(ROLLING_SUMMARY_MAX_CHARS).collect();
        }
    }
    rendered
}

fn build_folded_rolling_thread_summary(
    thread: &Value,
    session_id: &str,
    dropped_items: &[&Value],
    live_items: &[&Value],
    is_browser_thread: bool,
    ctx_engine: Option<&kite_ctx::ContextEngine>,
) -> Option<String> {
    if dropped_items.is_empty() {
        return None;
    }
    let Some(eng) = ctx_engine else {
        return build_rolling_thread_summary_cached(session_id, dropped_items, is_browser_thread);
    };

    let dropped_fold_msgs: Vec<kite_ctx::FoldMessage> = dropped_items
        .iter()
        .enumerate()
        .filter(|(_, item)| !(is_browser_thread && is_browser_tool_item(item)))
        .filter_map(|(idx, item)| thread_item_to_fold_message(idx, item))
        .collect();
    if dropped_fold_msgs.is_empty() {
        return None;
    }

    let parent_thread_id = thread
        .get("forkedFromThreadId")
        .or_else(|| thread.get("parentThreadId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != session_id);

    let mut fold_state = kite_ctx::load_fold_state(eng.store(), session_id)
        .ok()
        .flatten();
    let mut state_dirty = false;

    if fold_state.is_none() {
        if let Some(parent_id) = parent_thread_id {
            if let Ok(Some(parent_state)) = kite_ctx::load_fold_state(eng.store(), parent_id) {
                let mut child_all_msgs = dropped_fold_msgs.clone();
                for (idx, item) in live_items.iter().enumerate() {
                    if let Some(m) = thread_item_to_fold_message(dropped_items.len() + idx, item) {
                        child_all_msgs.push(m);
                    }
                }
                let plan = kite_ctx::plan_fork_adoption(&parent_state, &child_all_msgs);
                if !plan.adopted_block_ids.is_empty() {
                    let mut child_state = kite_ctx::FoldState::default();
                    kite_ctx::apply_fork_adoption(&parent_state, &mut child_state, &plan);
                    fold_state = Some(child_state);
                    state_dirty = true;
                }
            }
        }
    }

    let fold_cfg = kite_ctx::FoldConfig {
        preserve_recent_messages: 0,
        ..kite_ctx::FoldConfig::default()
    };
    let mut state = fold_state.unwrap_or_default();
    let total_tokens: usize = dropped_fold_msgs
        .iter()
        .map(|m| kite_ctx::estimate_tokens(&m.text))
        .sum();
    let turn_out = kite_ctx::process_turn(&dropped_fold_msgs, &state, &fold_cfg, total_tokens);
    state = turn_out.state;

    let covered_ids: std::collections::HashSet<String> = state
        .blocks
        .iter()
        .filter(|b| b.active || b.restored_inline)
        .flat_map(|b| b.effective_message_ids.iter().cloned())
        .collect();

    let uncovered_refs: Vec<String> = dropped_fold_msgs
        .iter()
        .filter(|m| !covered_ids.contains(&m.id))
        .filter_map(|m| state.ref_by_raw.get(&m.id).cloned())
        .collect();

    let mut fold_boundary_crossed = false;
    if let (Some(start_ref), Some(end_ref)) = (uncovered_refs.first(), uncovered_refs.last()) {
        let topic = format!("dropped_batch_{}", state.next_block_id);
        let spec = kite_ctx::FoldRangeSpec {
            start_ref: start_ref.clone(),
            end_ref: end_ref.clone(),
            summary: String::new(),
            topic: Some(topic),
        };
        let res = kite_ctx::apply_fold(
            &dropped_fold_msgs,
            &state,
            &[spec],
            &fold_cfg,
            Some(eng.ccr()),
        );
        if res.blocks_created > 0 {
            state = res.state;
            fold_boundary_crossed = true;
            state_dirty = true;
        }
    }

    // Consolidate aged Tier-1 blocks into Tier-2 when threshold is reached.
    let active_t1_ids: Vec<String> = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline && b.tier == 1)
        .map(|b| b.block_id.clone())
        .collect();
    if active_t1_ids.len() >= fold_cfg.tier2_trigger_blocks {
        let consolidate_count = fold_cfg.tier2_trigger_blocks;
        if let (Some(start_b), Some(end_b)) = (
            active_t1_ids.first(),
            active_t1_ids.get(consolidate_count - 1),
        ) {
            let spec = kite_ctx::FoldRangeSpec {
                start_ref: start_b.clone(),
                end_ref: end_b.clone(),
                summary: String::new(),
                topic: Some(format!("tier2_milestone_{}", state.next_block_id)),
            };
            let res = kite_ctx::apply_fold(
                &dropped_fold_msgs,
                &state,
                &[spec],
                &fold_cfg,
                Some(eng.ccr()),
            );
            if res.blocks_created > 0 {
                state = res.state;
                fold_boundary_crossed = true;
                state_dirty = true;
            }
        }
    }

    if state_dirty {
        let _ = kite_ctx::save_fold_state(eng.store(), session_id, parent_thread_id, &state);
    }

    let active_blocks: Vec<&kite_ctx::FoldBlock> = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline)
        .collect();
    if active_blocks.is_empty() {
        return build_rolling_thread_summary_cached(session_id, dropped_items, is_browser_thread);
    }

    let post_messages: Vec<kite_ctx::FoldMessage> = active_blocks
        .iter()
        .map(|b| {
            let first_ref = b
                .effective_message_ids
                .first()
                .and_then(|id| state.ref_by_raw.get(id))
                .map(String::as_str)
                .unwrap_or("m00000");
            let last_ref = b
                .effective_message_ids
                .last()
                .and_then(|id| state.ref_by_raw.get(id))
                .map(String::as_str)
                .unwrap_or(first_ref);
            let ccr_ptr = b
                .ccr_hash
                .as_deref()
                .map(|h| format!(" <<ccr:{h}>>"))
                .unwrap_or_default();
            kite_ctx::FoldMessage {
                id: format!("fold-block-{}", b.block_id),
                role: kite_ctx::FoldRole::System,
                content_type: kite_ctx::FoldContentType::Text,
                text: format!(
                    "- [{} T{} {}..{}] {}: {}{}",
                    b.block_id, b.tier, first_ref, last_ref, b.topic, b.summary, ccr_ptr
                ),
                tool_name: None,
                tool_call_id: None,
            }
        })
        .collect();

    let digest = kite_ctx::view_latch_config_digest(true, true, ROLLING_SUMMARY_MAX_CHARS);
    let latched_msgs = if let Ok(mut guard) = thread_view_latch_cache().lock() {
        let latch_state = guard.entry(session_id.to_string()).or_default();
        if fold_boundary_crossed {
            kite_ctx::reset_view_latches(latch_state);
        }
        kite_ctx::apply_view_latch(
            &dropped_fold_msgs,
            &post_messages,
            &state.ref_by_raw,
            latch_state,
            &digest,
        )
    } else {
        post_messages
    };

    let block_lines: Vec<String> = latched_msgs
        .into_iter()
        .filter(|m| m.id.starts_with("fold-block-"))
        .map(|m| m.text)
        .collect();
    if block_lines.is_empty() {
        return build_rolling_thread_summary_cached(session_id, dropped_items, is_browser_thread);
    }

    let prefix = format!(
        "{ROLLING_SUMMARY_HEADER}\nCompacted {} earlier block(s):\n",
        block_lines.len()
    );
    let body = block_lines.join("\n");
    Some(truncate_rolling_summary_to_budget(&prefix, &body))
}

fn format_rolling_summary_line(item: &Value, is_browser_thread: bool) -> Option<String> {
    let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
    match kind {
        "user" => {
            if text.is_empty() {
                return None;
            }
            let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
            let clipped: String = collapsed.chars().take(160).collect();
            Some(format!("- User: {clipped}"))
        }
        "assistant" => {
            if text.is_empty() {
                return None;
            }
            let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
            let clipped: String = collapsed.chars().take(200).collect();
            Some(format!("- Assistant: {clipped}"))
        }
        "tool" => {
            if is_browser_thread && is_browser_tool_item(item) {
                return None;
            }
            let tool_name = item
                .get("toolName")
                .or_else(|| item.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("tool");
            let status = item
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("completed");
            let first_line = text
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .unwrap_or("");
            let clipped: String = first_line.chars().take(100).collect();
            if clipped.is_empty() {
                Some(format!("- Tool {tool_name} ({status})"))
            } else {
                Some(format!("- Tool {tool_name} ({status}): {clipped}"))
            }
        }
        _ => None,
    }
}

fn build_rolling_thread_summary_cached(
    session_id: &str,
    dropped_items: &[&Value],
    is_browser_thread: bool,
) -> Option<String> {
    if dropped_items.is_empty() {
        return None;
    }
    let dropped_count = dropped_items.len();
    let cache_key = (session_id.to_string(), dropped_count);

    let mut digest_src = String::new();
    let mut lines: Vec<String> = Vec::new();
    for item in dropped_items {
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
        digest_src.push_str(id);
        digest_src.push('|');
        digest_src.push_str(kind);
        digest_src.push('|');
        digest_src.push_str(text);
        digest_src.push('\n');
        if let Some(line) = format_rolling_summary_line(item, is_browser_thread) {
            lines.push(line);
        }
    }
    if lines.is_empty() {
        return None;
    }

    let content_digest = kite_ctx::sha256_hex(&digest_src);
    if let Ok(mut guard) = rolling_summary_cache().lock() {
        if let Some((cached_digest, cached_summary)) = guard.entries.get(&cache_key).cloned() {
            if cached_digest == content_digest {
                if let Some(pos) = guard.order.iter().position(|k| k == &cache_key) {
                    guard.order.remove(pos);
                }
                guard.order.push_back(cache_key);
                return Some(cached_summary);
            }
        }
    }

    let prefix = format!(
        "{ROLLING_SUMMARY_HEADER}\nCompacted {} earlier item(s):\n",
        lines.len()
    );
    let body = lines.join("\n");
    let mut rendered = format!("{prefix}{body}");
    if rendered.chars().count() > ROLLING_SUMMARY_MAX_CHARS {
        let prefix_chars = prefix.chars().count();
        let budget = ROLLING_SUMMARY_MAX_CHARS.saturating_sub(prefix_chars);
        let folded_body = if budget > 32 {
            let candidate = kite_ctx::truncate_utf8_head_tail(
                &body,
                budget,
                kite_ctx::GENERAL_HEAD_RATIO,
                None,
            );
            if candidate.chars().count() <= budget {
                candidate
            } else {
                candidate.chars().take(budget).collect()
            }
        } else {
            body.chars().take(budget).collect()
        };
        rendered = format!("{prefix}{folded_body}");
        if rendered.chars().count() > ROLLING_SUMMARY_MAX_CHARS {
            rendered = rendered.chars().take(ROLLING_SUMMARY_MAX_CHARS).collect();
        }
    }

    if let Ok(mut guard) = rolling_summary_cache().lock() {
        if let Some(pos) = guard.order.iter().position(|k| k == &cache_key) {
            guard.order.remove(pos);
        } else if guard.order.len() >= ROLLING_SUMMARY_CACHE_CAPACITY {
            if let Some(oldest) = guard.order.pop_front() {
                guard.entries.remove(&oldest);
            }
        }
        guard.order.push_back(cache_key.clone());
        guard
            .entries
            .insert(cache_key, (content_digest, rendered.clone()));
    }

    Some(rendered)
}

#[allow(clippy::too_many_arguments)]
fn append_thread_history_item(
    context_buffer: &mut String,
    item: &Value,
    is_cold_superseded: bool,
    ctx_engine: Option<&kite_ctx::ContextEngine>,
    session_id: &str,
    agent_name: &str,
    provider_name: &str,
    model_name: &str,
) {
    let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "user" => {
            let atts = item
                .get("attachments")
                .and_then(|v| v.as_array())
                .map(|a| a.as_slice())
                .unwrap_or(&[]);
            let formatted = crate::chat::format_prompt_with_attachments(text.trim(), atts);
            context_buffer.push_str("\n[User]:\n");
            context_buffer.push_str(formatted.trim());
            context_buffer.push('\n');
        }
        "assistant" => {
            context_buffer.push_str("\n[Assistant]:\n");
            let trimmed = text.trim();
            if trimmed.chars().count() > 4000 || trimmed.len() > 1200 {
                if let Some(compressed) = compress_thread_segment_cached(
                    ctx_engine,
                    trimmed,
                    4000,
                    session_id,
                    agent_name,
                    provider_name,
                    model_name,
                ) {
                    context_buffer.push_str(&compressed);
                    context_buffer.push('\n');
                } else {
                    let clipped: String = trimmed.chars().take(4000).collect();
                    context_buffer.push_str(&clipped);
                    context_buffer.push_str("\n... [output truncated for brevity] ...\n");
                }
            } else {
                context_buffer.push_str(trimmed);
                context_buffer.push('\n');
            }
        }
        "tool" => {
            let tool_name = item
                .get("toolName")
                .or_else(|| item.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("tool");
            let status = item
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("completed");
            context_buffer.push_str(&format!("\n[Tool Call: {} ({})]\n", tool_name, status));
            let trimmed = text.trim();
            if is_cold_superseded {
                let collapsed = collapse_superseded_browser_snapshot(
                    ctx_engine,
                    trimmed,
                    session_id,
                    agent_name,
                    provider_name,
                    model_name,
                );
                context_buffer.push_str(&collapsed);
                context_buffer.push('\n');
            } else if !is_browser_tool_item(item)
                && (trimmed.chars().count() > 600
                    || trimmed.len() > 800
                    || (looks_like_json_payload(trimmed) && trimmed.len() > 400))
            {
                if let Some(filtered) = filter_non_browser_tool_payload_cached(
                    ctx_engine,
                    item,
                    tool_name,
                    trimmed,
                    session_id,
                    agent_name,
                    provider_name,
                    model_name,
                ) {
                    context_buffer.push_str(&filtered);
                    context_buffer.push('\n');
                } else if trimmed.chars().count() > 1500 || trimmed.len() > 900 {
                    let clipped: String = trimmed.chars().take(1500).collect();
                    let total_chars = trimmed.chars().count();
                    context_buffer.push_str(&clipped);
                    context_buffer.push_str(&format!(
                        "\n... [clipped {} characters] ...\n",
                        total_chars.saturating_sub(1500)
                    ));
                } else {
                    context_buffer.push_str(trimmed);
                    context_buffer.push('\n');
                }
            } else if trimmed.chars().count() > 1500 || trimmed.len() > 900 {
                if let Some(compressed) = compress_thread_segment_cached(
                    ctx_engine,
                    trimmed,
                    1500,
                    session_id,
                    agent_name,
                    provider_name,
                    model_name,
                ) {
                    context_buffer.push_str(&compressed);
                    context_buffer.push('\n');
                } else {
                    let clipped: String = trimmed.chars().take(1500).collect();
                    let total_chars = trimmed.chars().count();
                    context_buffer.push_str(&clipped);
                    context_buffer.push_str(&format!(
                        "\n... [clipped {} characters] ...\n",
                        total_chars.saturating_sub(1500)
                    ));
                }
            } else {
                context_buffer.push_str(trimmed);
                context_buffer.push('\n');
            }
        }
        _ => {}
    }
}

fn strip_swarm_command_prefix(text: &str) -> &str {
    let trimmed = text.trim();
    for prefix in ["/kite-swarm", "/swarm"] {
        if trimmed
            .get(..prefix.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
        {
            let rest = &trimmed[prefix.len()..];
            if rest.is_empty() || rest.starts_with(char::is_whitespace) {
                return rest.trim();
            }
        }
    }
    trimmed
}

fn is_browser_tool_item(item: &Value) -> bool {
    if item.get("kind").and_then(|v| v.as_str()) != Some("tool") {
        return false;
    }
    let name_hit = item
        .get("toolName")
        .or_else(|| item.get("title"))
        .and_then(|v| v.as_str())
        .is_some_and(|n| {
            let lower = n.to_ascii_lowercase();
            lower.contains("browser") || lower.contains("android")
        });
    if name_hit {
        return true;
    }
    let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
    let trimmed = text.trim_start();
    trimmed.starts_with("[browser:")
        || trimmed.starts_with("[android:")
        || text.contains("\"action\":\"snapshot\"")
        || text.contains("\"action\": \"snapshot\"")
        || text.contains("\"action\":\"open\"")
        || text.contains("\"action\": \"open\"")
        || text.contains("\"hostFacts\"")
}

fn is_browser_snapshot_item(item: &Value) -> bool {
    if !is_browser_tool_item(item) {
        return false;
    }
    let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
    text.len() > 300
        && (text.contains("[browser:snapshot]")
            || text.contains("[browser:open]")
            || text.contains("[android:snapshot]")
            || text.contains("[android:open]")
            || text.contains("\"snapshot\":")
            || text.contains("\"action\":\"snapshot\"")
            || text.contains("\"action\": \"snapshot\""))
}

fn extract_browser_surface_key(text: &str) -> String {
    for prefix in ["surface=", "device="] {
        if let Some(pos) = text.find(prefix) {
            let rest = &text[pos + prefix.len()..];
            let tok: String = rest
                .chars()
                .take_while(|c| !c.is_whitespace() && *c != ',' && *c != ')')
                .collect();
            if !tok.is_empty() {
                return tok;
            }
        }
    }
    for pat in [
        "\"surfaceId\":\"",
        "\"surfaceId\": \"",
        "\"deviceSerial\":\"",
        "\"deviceSerial\": \"",
    ] {
        if let Some(pos) = text.find(pat) {
            let rest = &text[pos + pat.len()..];
            if let Some(end) = rest.find('"') {
                if end > 0 {
                    return rest[..end].to_string();
                }
            }
        }
    }
    "default".to_string()
}

fn compute_thread_idle_secs(thread: &Value, past_items: &[&Value]) -> u64 {
    if let Some(explicit) = thread
        .get("idleSecs")
        .or_else(|| thread.get("idle_secs"))
        .and_then(|v| v.as_u64())
    {
        return explicit;
    }
    let raw_ts = thread
        .get("updatedAt")
        .or_else(|| thread.get("lastActivityAt"))
        .and_then(|v| v.as_u64())
        .or_else(|| {
            past_items.last().and_then(|it| {
                it.get("timestamp")
                    .or_else(|| it.get("createdAt"))
                    .or_else(|| it.get("updatedAt"))
                    .and_then(|v| v.as_u64())
            })
        });
    let Some(mut ts) = raw_ts else {
        return 0;
    };
    if ts > 1_000_000_000_000 {
        ts /= 1000;
    }
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    now_secs.saturating_sub(ts)
}

fn record_browser_history_prune_once(
    ctx_engine: Option<&kite_ctx::ContextEngine>,
    dedup_key: &str,
    session_id: &str,
    agent_name: &str,
    provider_name: &str,
    model_name: &str,
    raw_tokens: usize,
    compressed_tokens: usize,
) {
    static SEEN: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    let seen = SEEN.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()));
    let db_scope = std::env::var(kite_ctx::ENV_DB_PATH).unwrap_or_default();
    let cache_key = format!("{db_scope}|{session_id}|{dedup_key}");
    if let Ok(mut guard) = seen.lock() {
        if !guard.insert(cache_key) {
            return;
        }
        if guard.len() > 1024 {
            guard.clear();
        }
    }
    if let Some(eng) = ctx_engine {
        if raw_tokens > compressed_tokens {
            let _ = eng.ledger().record(&kite_ctx::LedgerEventInput {
                session_id: session_id.to_string(),
                agent: agent_name.to_string(),
                provider: provider_name.to_string(),
                model: model_name.to_string(),
                category: "browser".to_string(),
                command_or_tool: "browser:history_prune".to_string(),
                raw_tokens,
                compressed_tokens,
                cache_hit: false,
                overhead_ms: 1,
            });
        }
    }
}

fn build_earlier_browser_trail(
    dropped: &[&Value],
    ctx_engine: Option<&kite_ctx::ContextEngine>,
    session_id: &str,
    agent_name: &str,
    provider_name: &str,
    model_name: &str,
) -> Option<String> {
    let browser_items: Vec<&Value> = dropped
        .iter()
        .copied()
        .filter(|it| is_browser_tool_item(it))
        .collect();
    if browser_items.is_empty() {
        return None;
    }

    let mut raw_bundle = String::new();
    let mut lines = Vec::new();
    let skip = browser_items.len().saturating_sub(6);
    if skip > 0 {
        lines.push(format!("- ... (+{skip} earlier browser calls)"));
    }
    for (i, item) in browser_items.iter().enumerate() {
        let tool = item
            .get("toolName")
            .or_else(|| item.get("title"))
            .and_then(|v| v.as_str())
            .unwrap_or("kite_browser");
        let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
        raw_bundle.push_str(tool);
        raw_bundle.push_str(": ");
        raw_bundle.push_str(text);
        raw_bundle.push('\n');
        if i >= skip {
            let first_line = text
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .unwrap_or("");
            let clipped: String = first_line.chars().take(120).collect();
            lines.push(format!("- {tool}: {clipped}"));
        }
    }

    let preview: String = raw_bundle.chars().take(240).collect();
    let ccr_hash = ctx_engine.and_then(|eng| {
        eng.ccr()
            .put(&raw_bundle, &preview, "browser_history_prune", session_id)
            .ok()
    });
    let ccr_part = ccr_hash
        .as_deref()
        .map(|h| format!("; <<ccr:{h}>>"))
        .unwrap_or_default();
    let rendered = format!(
        "[Earlier browser trail ({} calls{ccr_part})]\n{}\n",
        browser_items.len(),
        lines.join("\n")
    );
    let raw_tokens = kite_ctx::estimate_tokens(&raw_bundle);
    let comp_tokens = kite_ctx::estimate_tokens(&rendered);
    let trail_hash = kite_ctx::sha256_hex(&raw_bundle);
    record_browser_history_prune_once(
        ctx_engine,
        &trail_hash,
        session_id,
        agent_name,
        provider_name,
        model_name,
        raw_tokens,
        comp_tokens,
    );
    Some(rendered)
}

fn collapse_superseded_browser_snapshot(
    ctx_engine: Option<&kite_ctx::ContextEngine>,
    trimmed: &str,
    session_id: &str,
    agent_name: &str,
    provider_name: &str,
    model_name: &str,
) -> String {
    let surface = extract_browser_surface_key(trimmed);
    let preview: String = trimmed.chars().take(240).collect();
    let ccr_hash = ctx_engine.and_then(|eng| {
        eng.ccr()
            .put(trimmed, &preview, "browser_snapshot_superseded", session_id)
            .ok()
    });
    let ccr_part = ccr_hash
        .as_deref()
        .map(|h| format!("; <<ccr:{h}>>"))
        .unwrap_or_default();
    let collapsed = format!("[Superseded browser snapshot for {surface}{ccr_part}]");
    let raw_tokens = kite_ctx::estimate_tokens(trimmed);
    let comp_tokens = kite_ctx::estimate_tokens(&collapsed);
    let dedup_key = format!("snap:{}", kite_ctx::sha256_hex(trimmed));
    record_browser_history_prune_once(
        ctx_engine,
        &dedup_key,
        session_id,
        agent_name,
        provider_name,
        model_name,
        raw_tokens,
        comp_tokens,
    );
    collapsed
}

fn compress_thread_segment_cached(
    ctx_engine: Option<&kite_ctx::ContextEngine>,
    trimmed: &str,
    max_chars: usize,
    session_id: &str,
    agent_name: &str,
    provider_name: &str,
    model_name: &str,
) -> Option<String> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    let db_scope = std::env::var(kite_ctx::ENV_DB_PATH).unwrap_or_default();
    let key = kite_ctx::sha256_hex(&format!("{db_scope}|{session_id}|{max_chars}|{trimmed}"));

    if let Ok(guard) = cache.lock() {
        if let Some(cached) = guard.get(&key) {
            return Some(cached.clone());
        }
    }

    let compressed = ctx_engine?
        .compress_runtime_segment(
            trimmed,
            max_chars,
            "runtime:thread_history",
            session_id,
            agent_name,
            provider_name,
            model_name,
        )
        .ok()?;

    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= 512 {
            guard.clear();
        }
        guard.insert(key, compressed.clone());
    }

    Some(compressed)
}

fn is_command_tool_hint(command: Option<&str>, tool_name: &str) -> bool {
    if command.is_some_and(|c| !c.trim().is_empty()) {
        return true;
    }
    let lower = tool_name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "shell" | "command" | "exec" | "bash" | "powershell" | "pwsh" | "run_command" | "terminal"
    ) || lower.contains("command")
        || lower.contains("shell")
        || lower.contains("exec")
}

fn looks_like_json_payload(trimmed: &str) -> bool {
    (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
}

fn ensure_ccr_spill_within_budget(
    eng: &kite_ctx::ContextEngine,
    raw: &str,
    candidate: String,
    max_chars: usize,
    existing_hash: Option<&str>,
    session_id: &str,
) -> String {
    if candidate.chars().count() <= max_chars {
        return candidate;
    }
    let folded = kite_ctx::truncate_utf8_head_tail(
        &candidate,
        max_chars,
        kite_ctx::GENERAL_HEAD_RATIO,
        None,
    );
    if folded.contains("<<ccr:") {
        return folded;
    }
    let hash = existing_hash.map(ToOwned::to_owned).or_else(|| {
        let preview: String = raw.chars().take(240).collect();
        eng.ccr()
            .put(raw, &preview, "runtime:thread_tool", session_id)
            .ok()
    });
    match hash {
        Some(h) => format!("{folded}\n[Full output in <<ccr:{h}>>]"),
        None => folded,
    }
}

fn filter_non_browser_tool_payload_cached(
    ctx_engine: Option<&kite_ctx::ContextEngine>,
    item: &Value,
    tool_name: &str,
    trimmed: &str,
    session_id: &str,
    agent_name: &str,
    provider_name: &str,
    model_name: &str,
) -> Option<String> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    let cmd_opt = item.get("command").and_then(Value::as_str);
    let cmd_hint = cmd_opt.unwrap_or(tool_name);
    let db_scope = std::env::var(kite_ctx::ENV_DB_PATH).unwrap_or_default();
    let key = kite_ctx::sha256_hex(&format!("{db_scope}|{session_id}|tool|{cmd_hint}|{trimmed}"));

    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(cached) = guard.get(&key) {
            return Some(cached.clone());
        }
    }

    let eng = ctx_engine?;
    let start = std::time::Instant::now();
    let out = if is_command_tool_hint(cmd_opt, tool_name) {
        let cmd = cmd_opt
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .unwrap_or(tool_name);
        let cmd_args: Vec<String> = cmd.split_whitespace().map(str::to_string).collect();
        let filtered =
            kite_ctx::filter_command_output_with_ccr(&cmd_args, trimmed, "", 0, Some(eng.ccr()));
        let bounded = ensure_ccr_spill_within_budget(
            eng,
            trimmed,
            filtered.text,
            1500,
            None,
            session_id,
        );
        let raw_tokens = kite_ctx::estimate_tokens(trimmed);
        let comp_tokens = kite_ctx::estimate_tokens(&bounded);
        if raw_tokens > comp_tokens {
            let _ = eng.ledger().record(&kite_ctx::LedgerEventInput {
                session_id: session_id.to_string(),
                agent: agent_name.to_string(),
                provider: provider_name.to_string(),
                model: model_name.to_string(),
                category: "runtime".to_string(),
                command_or_tool: "runtime:thread_tool".to_string(),
                raw_tokens,
                compressed_tokens: comp_tokens,
                cache_hit: false,
                overhead_ms: start.elapsed().as_millis() as u64,
            });
        }
        bounded
    } else if looks_like_json_payload(trimmed) {
        match kite_ctx::SmartCrusher::default().crush(trimmed, Some(eng.ccr())) {
            Ok(crushed) => {
                let bounded = ensure_ccr_spill_within_budget(
                    eng,
                    trimmed,
                    crushed.output,
                    1500,
                    crushed.ccr_hash.as_deref(),
                    session_id,
                );
                let raw_tokens = kite_ctx::estimate_tokens(trimmed);
                let comp_tokens = kite_ctx::estimate_tokens(&bounded);
                if raw_tokens > comp_tokens {
                    let _ = eng.ledger().record(&kite_ctx::LedgerEventInput {
                        session_id: session_id.to_string(),
                        agent: agent_name.to_string(),
                        provider: provider_name.to_string(),
                        model: model_name.to_string(),
                        category: "runtime".to_string(),
                        command_or_tool: "runtime:thread_tool".to_string(),
                        raw_tokens,
                        compressed_tokens: comp_tokens,
                        cache_hit: false,
                        overhead_ms: start.elapsed().as_millis() as u64,
                    });
                }
                bounded
            }
            Err(_) => eng
                .compress_runtime_segment(
                    trimmed,
                    1500,
                    "runtime:thread_tool",
                    session_id,
                    agent_name,
                    provider_name,
                    model_name,
                )
                .ok()?,
        }
    } else {
        eng.compress_runtime_segment(
            trimmed,
            1500,
            "runtime:thread_tool",
            session_id,
            agent_name,
            provider_name,
            model_name,
        )
        .ok()?
    };

    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= 512 {
            guard.clear();
        }
        guard.insert(key, out.clone());
    }

    Some(out)
}

#[cfg(test)]
mod turn_pump_tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    #[test]
    fn collect_in_flight_bg_cmds_reads_only_running_bg_tasks() {
        let tid = format!("turn-bg-collect-{}", Uuid::new_v4().simple());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "items": [
                    {
                        "id": "done-bg",
                        "status": "completed",
                        "text": "Tool is running as a background task with task id: conv-done/task-1\n"
                    },
                    {
                        "id": "live-bg",
                        "status": "running",
                        "text": "Tool is running as a background task with task id: conv-live/task-7\n"
                    }
                ]
            }));
        }
        let (has_bg, ids) = collect_in_flight_bg_cmds(&tid);
        assert!(has_bg);
        assert_eq!(ids, HashSet::from(["conv-live/task-7".to_string()]));
        threads()
            .lock()
            .unwrap()
            .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }

    #[test]
    fn process_pump_activity_line_parses_once_tracks_step_index_and_bg_cmd_lifecycle() {
        let uid = Uuid::new_v4().simple().to_string();
        let tid = format!("turn-act-th-{uid}");
        let rid = format!("turn-act-run-{uid}");
        let aid = format!("turn-act-asst-{uid}");
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "status": "running",
                "provider": "antigravity",
                "items": [{ "id": aid, "kind": "assistant", "text": "", "streaming": true }],
            }));
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), rid.clone());
            live.runs.insert(
                rid.clone(),
                TurnRun {
                    revision: "rev".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: aid.clone(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        let mut last_step = None;
        let mut active_bg = HashSet::new();
        let mut has_bg = false;

        let text_line = r#"{"event":"step_update","step_update":{"step_index":12,"step_type":"agent_response","text_delta":"Working..."}}"#;
        assert!(process_pump_activity_line(
            &tid,
            &rid,
            &aid,
            text_line,
            true,
            &mut last_step,
            &mut active_bg,
            &mut has_bg,
        ));
        assert_eq!(last_step, Some(12));
        assert!(!has_bg);

        let bg_start = json!({
            "event": "step_update",
            "step_update": {
                "step_index": 13,
                "step_type": "tool",
                "state": "RUNNING",
                "tool_name": "run_command",
                "tool_info": {
                    "id": "call-bg-99",
                    "output": "Tool is running as a background task with task id: conv-t/task-99\n"
                }
            }
        })
        .to_string();
        assert!(process_pump_activity_line(
            &tid,
            &rid,
            &aid,
            &bg_start,
            true,
            &mut last_step,
            &mut active_bg,
            &mut has_bg,
        ));
        assert_eq!(last_step, Some(13));
        assert!(has_bg);
        assert!(active_bg.contains("conv-t/task-99"));

        let bg_done = json!({
            "event": "step_update",
            "step_update": {
                "step_index": 14,
                "step_type": "system_message",
                "content": "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-06T00:00:00Z sender=conv-t/task-99 priority=MESSAGE_PRIORITY_HIGH content=Task id \"conv-t/task-99\" finished with result:\nok\n</SYSTEM_MESSAGE>"
            }
        })
        .to_string();
        let _ = process_pump_activity_line(
            &tid,
            &rid,
            &aid,
            &bg_done,
            true,
            &mut last_step,
            &mut active_bg,
            &mut has_bg,
        );
        assert_eq!(last_step, Some(14));
        assert!(!has_bg);
        assert!(active_bg.is_empty());

        // Non-JSON line falls back cleanly without panicking.
        assert!(!process_pump_activity_line(
            &tid,
            &rid,
            &aid,
            "not json",
            true,
            &mut last_step,
            &mut active_bg,
            &mut has_bg,
        ));

        {
            let mut live = live_turns().lock().unwrap();
            live.runs.remove(&rid);
            live.by_thread.remove(&tid);
        }
        threads()
            .lock()
            .unwrap()
            .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }

    #[test]
    fn append_active_subagents_context_excludes_swarm_members_and_swarm_runs() {
        let thread = json!({
            "id": "parent-swarm-filter",
            "subagentRuns": [
                {
                    "subagentId": "sub-standalone",
                    "role": "Researcher",
                    "provider": "antigravity",
                    "model": "gemini-4-hydrogen",
                    "status": "running",
                    "childThreadId": "child-standalone-1"
                },
                {
                    "subagentId": "sub-swarm-worker",
                    "role": "hunter",
                    "swarmMemberName": "hunter-1",
                    "status": "running",
                    "childThreadId": "child-swarm-run-1"
                }
            ],
            "swarmState": {
                "members": [
                    { "name": "tracker-1", "role": "tracker", "state": "working", "childThreadId": "child-swarm-member-1" }
                ]
            }
        });

        let enriched = append_active_subagents_context(&thread, "Continue task");
        assert!(enriched.contains("child-standalone-1"));
        assert!(!enriched.contains("child-swarm-run-1"));
        assert!(!enriched.contains("child-swarm-member-1"));
        assert!(!enriched.contains("hunter-1"));
        assert!(!enriched.contains("tracker-1"));

        let swarm_only = json!({
            "id": "parent-swarm-only",
            "subagentRuns": [
                {
                    "subagentId": "sub-swarm-worker",
                    "swarmMemberName": "hunter-1",
                    "status": "running",
                    "childThreadId": "child-swarm-run-1"
                }
            ],
            "swarmState": {
                "members": [
                    { "name": "tracker-1", "state": "working", "childThreadId": "child-swarm-member-1" }
                ]
            }
        });
        assert_eq!(
            append_active_subagents_context(&swarm_only, "Continue task"),
            "Continue task"
        );
    }

    #[test]
    fn assemble_thread_context_preserves_pinned_items_and_builds_bounded_rolling_summary() {
        let sid = format!("rolling-pin-{}", Uuid::new_v4().simple());
        let mut items: Vec<Value> = Vec::new();
        for idx in 0..12 {
            let pinned_user = idx == 0;
            let pinned_asst = idx == 1;
            let u_text = if pinned_user {
                "PINNED_ARCHITECTURE_DECISION_ALPHA".to_string()
            } else {
                format!("Earlier user prompt {idx}: {}", "detail ".repeat(24))
            };
            let a_text = if pinned_asst {
                "PINNED_ASSISTANT_CONSTRAINT_BETA".to_string()
            } else {
                format!("Earlier assistant response {idx}: {}", "analysis ".repeat(24))
            };
            items.push(json!({
                "id": format!("u-{idx}"),
                "kind": "user",
                "text": u_text,
                "pinned": pinned_user,
            }));
            items.push(json!({
                "id": format!("a-{idx}"),
                "kind": "assistant",
                "text": a_text,
                "pinned": pinned_asst,
            }));
        }

        let thread = json!({
            "id": sid,
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "idleSecs": 4000,
            "items": items.clone(),
        });

        let assembled = assemble_thread_context(&thread, "Latest follow-up");
        assert!(
            assembled.contains("PINNED_ARCHITECTURE_DECISION_ALPHA"),
            "pinned early user message must survive window trimming"
        );
        assert!(
            assembled.contains("PINNED_ASSISTANT_CONSTRAINT_BETA"),
            "pinned early assistant message must survive window trimming"
        );
        assert!(
            assembled.contains(ROLLING_SUMMARY_HEADER),
            "non-pinned dropped items must produce rolling thread summary"
        );
        assert!(
            assembled.contains("Earlier user prompt 11"),
            "recent window tail must remain intact"
        );

        let (_, after_header) = assembled
            .split_once(ROLLING_SUMMARY_HEADER)
            .expect("rolling summary header present");
        let rolling_block = after_header
            .split("\n[Pinned Earlier Context]")
            .next()
            .unwrap_or(after_header)
            .trim_end();
        let full_rolling_chars =
            ROLLING_SUMMARY_HEADER.chars().count() + rolling_block.chars().count();
        assert!(
            full_rolling_chars <= ROLLING_SUMMARY_MAX_CHARS,
            "rolling summary must stay <= 2400 chars (got {full_rolling_chars})"
        );

        // Direct unit check on rolling summary cache & hard 2_400 char cap
        let long_dropped: Vec<Value> = (0..30)
            .map(|i| {
                json!({
                    "id": format!("drop-{i}"),
                    "kind": if i % 2 == 0 { "user" } else { "assistant" },
                    "text": format!("Compacted segment {i}: {}", "payload ".repeat(30)),
                })
            })
            .collect();
        let dropped_refs: Vec<&Value> = long_dropped.iter().collect();
        let s1 = build_rolling_thread_summary_cached(&sid, &dropped_refs, false)
            .expect("non-empty rolling summary");
        assert!(s1.starts_with(ROLLING_SUMMARY_HEADER));
        assert!(
            s1.chars().count() <= ROLLING_SUMMARY_MAX_CHARS,
            "summary exceeded 2400 chars: {}",
            s1.chars().count()
        );
        assert!(s1.contains("Compacted segment 0"));

        let s2 = build_rolling_thread_summary_cached(&sid, &dropped_refs, false)
            .expect("cached rolling summary hit");
        assert_eq!(s1, s2);
    }

    #[test]
    fn assemble_thread_context_injects_remote_transfer_context_and_host_port_manifest() {
        let remote_transfer = json!({
            "direction": "imported",
            "sourceNodeId": "win-local",
            "sourceNodeName": "Windows Dev",
            "sourceOs": "windows",
            "targetOs": "linux",
            "sourceShell": "powershell",
            "targetShell": "bash",
            "sourceHost": {
                "os": "windows",
                "arch": "x86_64",
                "defaultShell": "powershell",
                "guiCapable": true,
                "toolchains": ["cargo", "node"],
                "providers": ["antigravity"],
                "mcpServers": [],
                "hostName": "win-dev",
                "appVersion": "0.1.132"
            },
            "targetHost": {
                "os": "linux",
                "arch": "x86_64",
                "defaultShell": "bash",
                "guiCapable": false,
                "toolchains": ["cargo", "node"],
                "providers": ["antigravity"],
                "mcpServers": [],
                "hostName": "ubuntu-vps",
                "appVersion": "0.1.132"
            },
            "portMode": "auto",
            "dirtyPatchApplied": true,
            "worktreeCreated": true,
            "gitBranch": "feat/linux-port-and-remote-nodes",
            "deferredChecks": ["[DEFER TO WINDOWS] npm run verify:desktop:e2e"],
            "hostPortManifest": "<host_port_manifest>\nsource_os: windows\ntarget_os: linux\nshell_translation: powershell -> bash\n</host_port_manifest>"
        });

        // Empty past_items (freshly ported or reset thread) still receives transfer context.
        let fresh_ported = json!({
            "id": format!("ported-empty-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "remoteTransfer": remote_transfer,
            "items": []
        });
        let fresh_assembled = assemble_thread_context(&fresh_ported, "Continue porting on Linux");
        assert!(
            fresh_assembled.contains("<remote_transfer_context>"),
            "fresh ported thread must inject <remote_transfer_context>: {fresh_assembled}"
        );
        assert!(
            fresh_assembled.contains("<host_port_manifest>"),
            "fresh ported thread must include <host_port_manifest>: {fresh_assembled}"
        );
        assert!(fresh_assembled.ends_with("Continue porting on Linux"));

        // No duplication when current_prompt already contains <remote_transfer_context>.
        let already_injected = "<remote_transfer_context>\nexisting\n</remote_transfer_context>\n\nResume now";
        let dedup_fresh = assemble_thread_context(&fresh_ported, already_injected);
        assert_eq!(dedup_fresh, already_injected);
        assert_eq!(dedup_fresh.matches("<remote_transfer_context>").count(), 1);

        // Non-empty history prepends transfer context ahead of rehydrated conversation history.
        let history_ported = json!({
            "id": format!("ported-history-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "remoteTransfer": fresh_ported["remoteTransfer"].clone(),
            "items": [
                {
                    "id": "u-1",
                    "kind": "user",
                    "text": "Start feature on Windows"
                },
                {
                    "id": "a-1",
                    "kind": "assistant",
                    "text": "Created initial module on Windows."
                }
            ]
        });
        let assembled = assemble_thread_context(&history_ported, "Finish tests on Linux");
        assert!(assembled.contains("<remote_transfer_context>"));
        assert!(assembled.contains("<host_port_manifest>"));
        assert_eq!(assembled.matches("<remote_transfer_context>").count(), 1);
        let transfer_idx = assembled.find("<remote_transfer_context>").unwrap();
        let history_idx = assembled.find("--- Previous Conversation History ---").unwrap();
        assert!(
            transfer_idx < history_idx,
            "<remote_transfer_context> must appear before conversation history"
        );
        assert!(assembled.contains("Start feature on Windows"));
        assert!(assembled.contains("--- Current Request ---\nFinish tests on Linux"));

        let dedup_history = assemble_thread_context(&history_ported, already_injected);
        assert_eq!(dedup_history.matches("<remote_transfer_context>").count(), 1);
    }

    #[test]
    fn assemble_thread_context_without_remote_transfer_is_unchanged() {
        let empty_thread = json!({
            "id": format!("plain-empty-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "items": []
        });
        assert_eq!(
            assemble_thread_context(&empty_thread, "Hello world"),
            "Hello world"
        );

        let no_items_thread = json!({
            "id": format!("plain-no-items-{}", Uuid::new_v4().simple()),
            "provider": "antigravity"
        });
        assert_eq!(
            assemble_thread_context(&no_items_thread, "Hello world"),
            "Hello world"
        );

        let history_thread = json!({
            "id": format!("plain-history-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "items": [
                {
                    "id": "u-1",
                    "kind": "user",
                    "text": "First question"
                },
                {
                    "id": "a-1",
                    "kind": "assistant",
                    "text": "First answer"
                }
            ]
        });
        let assembled = assemble_thread_context(&history_thread, "Second question");
        assert!(!assembled.contains("<remote_transfer_context>"));
        assert!(!assembled.contains("<host_port_manifest>"));
        assert!(assembled.starts_with("--- Previous Conversation History ---\n"));
        assert!(assembled.ends_with("\n--- Current Request ---\nSecond question"));
    }

    #[test]
    fn assemble_thread_context_without_primary_mirror_is_byte_identical() {
        let roaming = std::env::temp_dir().join(format!("kite-turn-nomirror-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&roaming).unwrap();

        let empty_thread = json!({
            "id": format!("nomirror-empty-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "items": []
        });
        assert_eq!(
            assemble_thread_context_with_roaming_dir(&empty_thread, "Hello world", &roaming),
            "Hello world"
        );

        let no_items_thread = json!({
            "id": format!("nomirror-noitems-{}", Uuid::new_v4().simple()),
            "provider": "antigravity"
        });
        assert_eq!(
            assemble_thread_context_with_roaming_dir(&no_items_thread, "Hello world", &roaming),
            "Hello world"
        );

        let history_thread = json!({
            "id": format!("nomirror-history-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "items": [
                { "id": "u-1", "kind": "user", "text": "First question" },
                { "id": "a-1", "kind": "assistant", "text": "First answer" }
            ]
        });
        let assembled = assemble_thread_context_with_roaming_dir(
            &history_thread,
            "Second question",
            &roaming,
        );
        assert!(!assembled.contains("<primary_host_context>"));
        assert!(assembled.starts_with("--- Previous Conversation History ---\n"));
        assert!(assembled.ends_with("\n--- Current Request ---\nSecond question"));

        let _ = std::fs::remove_dir_all(&roaming);
    }

    #[test]
    fn assemble_thread_context_injects_and_dedups_primary_host_context_for_project_and_argos_threads() {
        let roaming = std::env::temp_dir().join(format!("kite-turn-mirror-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&roaming).unwrap();

        let mirror_json = json!({
            "schemaVersion": 1,
            "exportedAtUnixMs": 1734160000000_i64,
            "sourceHostName": "desktop-primary",
            "sourceOs": "windows",
            "checksum": "test-checksum-turn",
            "sharedUserMd": "User prefers concise Rust answers.",
            "argosMemoryMd": "Primary Argos tracks active ODDs.",
            "argosLearned": [],
            "projectMemoryDigest": [],
            "activeWorkstreams": [
                {
                    "title": "Context Mirror Rollout",
                    "workspaceName": "kite",
                    "gitRemote": "https://github.com/org/kite.git",
                    "branch": "feat/linux-port-and-remote-nodes",
                    "status": "idle",
                    "updatedAtUnixMs": 1734160000000_i64,
                    "lastSummary": "Implemented S1-S4 mirror pipeline."
                }
            ],
            "repoStates": [
                {
                    "workspaceName": "kite",
                    "gitRemote": "https://github.com/org/kite.git",
                    "branch": "feat/linux-port-and-remote-nodes",
                    "headShaShort": "320fb6d",
                    "aheadCount": 1,
                    "behindCount": 0,
                    "dirtyFileCount": 2,
                    "capturedAtUnixMs": 1734160000000_i64
                }
            ]
        });
        std::fs::write(
            roaming.join("primary-context-mirror.json"),
            serde_json::to_string_pretty(&json!({
                "syncedAtUnixMs": 1734160000000_i64,
                "payload": mirror_json,
            }))
            .unwrap(),
        )
        .unwrap();

        // Matched project/coding thread
        let project_thread = json!({
            "id": format!("proj-mirror-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "workspaceName": "kite",
            "gitRemote": "https://github.com/org/kite.git",
            "workingDirectory": "/srv/repos/kite",
            "branch": "main",
            "headShaShort": "deadbee",
            "items": [
                { "id": "u-1", "kind": "user", "text": "Check repo state" },
                { "id": "a-1", "kind": "assistant", "text": "Checking now." }
            ]
        });
        let project_assembled = assemble_thread_context_with_roaming_dir(
            &project_thread,
            "Continue work",
            &roaming,
        );
        assert!(project_assembled.contains("<primary_host_context>"));
        assert!(project_assembled.contains("feat/linux-port-and-remote-nodes"));
        assert!(project_assembled.contains("320fb6d"));
        let proj_end = project_assembled
            .find("</primary_host_context>")
            .expect("closing tag for project primary_host_context");
        let proj_start = project_assembled
            .find("<primary_host_context>")
            .expect("opening tag for project primary_host_context");
        let proj_block_chars = project_assembled[proj_start..proj_end + "</primary_host_context>".len()]
            .chars()
            .count();
        assert!(proj_block_chars <= 1_600);

        let project_dedup = assemble_thread_context_with_roaming_dir(
            &project_thread,
            &project_assembled,
            &roaming,
        );
        assert_eq!(project_dedup.matches("<primary_host_context>").count(), 1);

        // Argos primary thread
        let argos_thread = json!({
            "id": format!("argos-mirror-{}", Uuid::new_v4().simple()),
            "provider": "antigravity",
            "profileId": crate::persist::ARGOS_PRIMARY_AGENT_ID,
            "items": []
        });
        let argos_assembled = assemble_thread_context_with_roaming_dir(
            &argos_thread,
            "Summarize active workstreams",
            &roaming,
        );
        assert!(argos_assembled.contains("<primary_host_context>"));
        let argos_end = argos_assembled
            .find("</primary_host_context>")
            .expect("closing tag for Argos primary_host_context");
        let argos_start = argos_assembled
            .find("<primary_host_context>")
            .expect("opening tag for Argos primary_host_context");
        let argos_block_chars = argos_assembled
            [argos_start..argos_end + "</primary_host_context>".len()]
            .chars()
            .count();
        assert!(argos_block_chars <= 4_500);

        let argos_dedup = assemble_thread_context_with_roaming_dir(
            &argos_thread,
            &argos_assembled,
            &roaming,
        );
        assert_eq!(argos_dedup.matches("<primary_host_context>").count(), 1);

        let _ = std::fs::remove_dir_all(&roaming);
    }

    #[test]
    fn assemble_thread_context_pins_first_user_and_persists_ccr_fold_blocks() {
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let sid = format!("fold-first-user-{}", Uuid::new_v4().simple());
        let mut items: Vec<Value> = Vec::new();
        for idx in 0..11 {
            let u_text = if idx == 0 {
                "ORIGINAL_TASK_INTENT_UNPINNED_ALPHA".to_string()
            } else {
                format!("User turn {idx}: {}", "context ".repeat(18))
            };
            items.push(json!({
                "id": format!("u-{idx}"),
                "kind": "user",
                "text": u_text,
            }));
            items.push(json!({
                "id": format!("a-{idx}"),
                "kind": "assistant",
                "text": format!("Assistant turn {idx} decided src/main.rs:42 because safety. {}", "detail ".repeat(18)),
            }));
        }

        let thread = json!({
            "id": sid,
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "idleSecs": 4000,
            "items": items,
        });
        let roaming = std::env::temp_dir().join(format!("kite-fold-roaming-{}", Uuid::new_v4().simple()));
        let assembled = assemble_thread_context_with_engine(
            &thread,
            "Continue",
            &roaming,
            Some(&engine),
        );
        assert!(
            assembled.contains("ORIGINAL_TASK_INTENT_UNPINNED_ALPHA"),
            "first user item must be unconditionally pinned even without pinned:true"
        );
        assert!(assembled.contains(ROLLING_SUMMARY_HEADER));
        assert!(
            assembled.contains("<<ccr:"),
            "folded blocks must expose retrievable CCR hash pointers"
        );

        let state = kite_ctx::load_fold_state(engine.store(), &sid)
            .unwrap()
            .expect("fold state persisted");
        assert!(!state.blocks.is_empty());
        let ccr_hash = state.blocks[0]
            .ccr_hash
            .as_deref()
            .expect("block must have ccr_hash");
        let retrieved = engine.ccr().retrieve(ccr_hash).unwrap();
        assert!(retrieved.original_text.contains("Assistant turn"));
        let _ = std::fs::remove_dir_all(&roaming);
    }

    #[test]
    fn assemble_thread_context_incremental_fold_preserves_existing_blocks_across_batches() {
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let sid = format!("fold-incremental-{}", Uuid::new_v4().simple());
        let roaming = std::env::temp_dir().join(format!("kite-fold-inc-{}", Uuid::new_v4().simple()));

        let make_items = |turns: usize| -> Vec<Value> {
            let mut items = Vec::new();
            for idx in 0..turns {
                items.push(json!({
                    "id": format!("u-{idx}"),
                    "kind": "user",
                    "text": if idx == 0 {
                        "ROOT_INTENT_BATCH".to_string()
                    } else {
                        format!("User turn {idx} task step")
                    },
                }));
                items.push(json!({
                    "id": format!("a-{idx}"),
                    "kind": "assistant",
                    "text": format!("Assistant turn {idx} completed src/lib.rs:{idx}0"),
                }));
            }
            items
        };

        let thread_b1 = json!({
            "id": sid,
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "idleSecs": 4000,
            "items": make_items(11),
        });
        let out_b1 = assemble_thread_context_with_engine(&thread_b1, "Next", &roaming, Some(&engine));
        // Quiet turn on identical items must produce byte-identical output via ViewLatch
        let out_b1_quiet = assemble_thread_context_with_engine(&thread_b1, "Next", &roaming, Some(&engine));
        assert_eq!(out_b1, out_b1_quiet, "quiet turns must remain byte-identical");

        let state_b1 = kite_ctx::load_fold_state(engine.store(), &sid)
            .unwrap()
            .expect("batch 1 fold state");
        let b1_first = state_b1.blocks[0].clone();

        // Advance past next batch boundary so new items are dropped
        let thread_b2 = json!({
            "id": sid,
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "idleSecs": 4000,
            "items": make_items(15),
        });
        let _out_b2 = assemble_thread_context_with_engine(&thread_b2, "Next 2", &roaming, Some(&engine));
        let state_b2 = kite_ctx::load_fold_state(engine.store(), &sid)
            .unwrap()
            .expect("batch 2 fold state");
        assert!(
            state_b2.blocks.len() > state_b1.blocks.len(),
            "new dropped batch must append new fold block"
        );
        assert_eq!(
            state_b2.blocks[0].summary, b1_first.summary,
            "existing fold block must not be re-summarized on incremental batch"
        );
        assert_eq!(state_b2.blocks[0].block_id, b1_first.block_id);
        let _ = std::fs::remove_dir_all(&roaming);
    }

    #[test]
    fn assemble_thread_context_fork_adoption_inherits_parent_blocks_without_mutating_parent() {
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let parent_sid = format!("fold-parent-{}", Uuid::new_v4().simple());
        let child_sid = format!("fold-child-{}", Uuid::new_v4().simple());
        let roaming = std::env::temp_dir().join(format!("kite-fold-fork-{}", Uuid::new_v4().simple()));

        let mut items = Vec::new();
        for idx in 0..11 {
            items.push(json!({
                "id": format!("u-{idx}"),
                "kind": "user",
                "text": format!("Parent user turn {idx}"),
            }));
            items.push(json!({
                "id": format!("a-{idx}"),
                "kind": "assistant",
                "text": format!("Parent assistant turn {idx} src/app.rs:{idx}"),
            }));
        }

        let parent_thread = json!({
            "id": parent_sid,
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "idleSecs": 4000,
            "items": items.clone(),
        });
        let _ = assemble_thread_context_with_engine(&parent_thread, "Parent next", &roaming, Some(&engine));
        let parent_before = kite_ctx::load_fold_state(engine.store(), &parent_sid)
            .unwrap()
            .expect("parent fold state");
        assert!(!parent_before.blocks.is_empty());

        let child_thread = json!({
            "id": child_sid,
            "forkedFromThreadId": parent_sid,
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "idleSecs": 4000,
            "items": items,
        });
        let child_out = assemble_thread_context_with_engine(&child_thread, "Child next", &roaming, Some(&engine));
        assert!(child_out.contains(&parent_before.blocks[0].block_id));

        let child_state = kite_ctx::load_fold_state(engine.store(), &child_sid)
            .unwrap()
            .expect("child fold state adopted");
        assert!(child_state
            .blocks
            .iter()
            .any(|b| b.block_id == parent_before.blocks[0].block_id));

        let parent_after = kite_ctx::load_fold_state(engine.store(), &parent_sid)
            .unwrap()
            .expect("parent fold state after child fork");
        assert_eq!(parent_before, parent_after, "parent fold state must not be mutated");
        let _ = std::fs::remove_dir_all(&roaming);
    }
}
