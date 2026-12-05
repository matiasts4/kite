//! Lasting grok session transport over `agent stdio`.

use std::collections::VecDeque;
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::chat::acp_engine::{
    format_initialize_line, format_prompt_line, format_rpc_line, format_session_load_line,
    format_session_new_line, format_set_config_option_line, json_rpc_id_u64,
    rpc_error_text as acp_rpc_error_text, rpc_request_id as acp_rpc_request_id,
    session_id_of as acp_session_id_of, AcpDialectId,
};
use crate::chat::drivers::{declaration, DriverProbe, SystemDriverProbe};
use crate::chat::runtime::bounded_notice;
use crate::chat::session::{
    parse_available_commands_update, SessionTransport, SlashCommandInfo, TransportEvent,
    TransportSpec,
};
use crate::chat::utils::resolve_bin;
use crate::hidden_exec::{spawn_streaming_with_owned_env, HiddenChild};

use super::antigravity::ParsedLine;
use super::controls::{
    frame_schema, grok_session_args, push_bounded, read_tail, verify_driver_version,
    GROK_DRIVER, GROK_HANDSHAKE_TIMEOUT, PersistentControls,
};

/// Environment variable gating the shared `grok agent stdio` ACP multiplexer pool.
pub const KITE_GROK_ACP_MUX_ENV: &str = "KITE_GROK_ACP_MUX";

/// Shared Grok ACP multiplexing is enabled by default unless `KITE_GROK_ACP_MUX` is `"0"`.
pub(crate) fn use_shared_grok_mux_from(raw: Option<&str>) -> bool {
    raw.map(str::trim) != Some("0")
}

/// Returns whether the shared `grok agent stdio` ACP multiplexer pool should be used.
pub fn use_shared_grok_mux() -> bool {
    use_shared_grok_mux_from(std::env::var(KITE_GROK_ACP_MUX_ENV).ok().as_deref())
}

pub(super) fn rpc_line(id: u64, method: &str, params: Value) -> String {
    format_rpc_line(id, method, params)
}

/// `initialize` for ACP stdio. Client `fs` and `terminal` overrides are omitted
/// so the provider executes its native filesystem and shell tools directly.
pub fn grok_initialize_line(id: u64) -> String {
    format_initialize_line(id, AcpDialectId::Grok)
}

/// `session/new` as the installed session guide documents it. No `_meta`.
pub fn grok_session_new_line(id: u64, cwd: &str) -> String {
    format_session_new_line(id, cwd)
}

/// `session/load` as the installed session guide documents it.
pub fn grok_session_load_line(id: u64, session_id: &str, cwd: &str) -> String {
    format_session_load_line(id, session_id, cwd)
}

/// `session/set_config_option` for `model` or `reasoning_effort`.
pub fn grok_config_line(id: u64, session_id: &str, config_id: &str, value: &str) -> String {
    format_set_config_option_line(id, session_id, config_id, value, true)
}

/// `session/prompt` as the installed agent-mode example documents it.
pub fn grok_prompt_line(id: u64, session_id: &str, prompt: &str) -> String {
    format_prompt_line(id, session_id, prompt)
}

fn trimmed_control(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

/// Model, then effort, then the message. Each line is one documented request.
pub fn grok_turn_lines(
    session_id: &str,
    controls: &PersistentControls,
    prompt: &str,
    next_id: &mut u64,
) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(model) = trimmed_control(&controls.model) {
        lines.push(grok_config_line(*next_id, session_id, "model", model));
        *next_id += 1;
    }
    if let Some(effort) = trimmed_control(&controls.effort) {
        lines.push(grok_config_line(
            *next_id,
            session_id,
            "reasoning_effort",
            effort,
        ));
        *next_id += 1;
    }
    lines.push(grok_prompt_line(*next_id, session_id, prompt));
    *next_id += 1;
    lines
}

fn rpc_request_id(value: &Value) -> Option<String> {
    acp_rpc_request_id(value)
}

pub(super) fn json_id(value: &Value) -> Option<u64> {
    json_rpc_id_u64(value)
}

pub(super) fn session_id_of(value: &Value) -> Option<String> {
    acp_session_id_of(value)
}

pub(super) fn rpc_error_text(value: &Value) -> String {
    acp_rpc_error_text(value)
}

/// One stdout line from `agent stdio`. A known message chunk becomes text.
/// A prompt response ends the turn. Anything else stays a notice.
pub fn parse_grok_line(line: &str, prompt_id: Option<u64>) -> ParsedLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ParsedLine::default();
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return ParsedLine {
            conversation_id: None,
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "grok wrote a non-JSON line (schema=non-json): {trimmed}"
            )))],
        };
    };

    let id = json_id(&value);
    let method = value.get("method").and_then(Value::as_str);
    if method.is_none() && (value.get("result").is_some() || value.get("error").is_some()) {
        let conversation_id = session_id_of(&value);
        if prompt_id.is_some() && id == prompt_id {
            if value.get("error").is_some() {
                return ParsedLine {
                    conversation_id,
                    events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                        "grok reported an error: {}",
                        rpc_error_text(&value)
                    )))],
                };
            }
            return ParsedLine {
                conversation_id,
                events: vec![TransportEvent::TurnEnded],
            };
        }
        return ParsedLine {
            conversation_id,
            events: Vec::new(),
        };
    }

    if matches!(
        method,
        Some("session/update") | Some("_x.ai/session/update") | Some("x.ai/session/update")
    ) {
        return parse_grok_update(trimmed, &value);
    }
    if matches!(
        method,
        Some("session/request_permission")
            | Some("permission/request")
            | Some("x.ai/ask_user_question")
            | Some("_x.ai/ask_user_question")
            | Some("AskUserQuestion")
            | Some("x.ai/exit_plan_mode")
            | Some("_x.ai/exit_plan_mode")
    ) {
        return ParsedLine {
            conversation_id: session_id_of(&value),
            events: vec![TransportEvent::Activity(trimmed.to_string())],
        };
    }

    if method.is_some() {
        if let Some(id) = rpc_request_id(&value) {
            return ParsedLine {
                conversation_id: session_id_of(&value),
                events: vec![TransportEvent::UnhandledRequest { id }],
            };
        }
    }

    ParsedLine {
        conversation_id: session_id_of(&value),
        events: vec![TransportEvent::Notice(bounded_notice(&format!(
            "grok sent an unknown frame (schema={})",
            frame_schema(&value)
        )))],
    }
}

fn parse_grok_update(raw: &str, value: &Value) -> ParsedLine {
    let update = value.pointer("/params/update").cloned().unwrap_or(Value::Null);
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let text = update
        .pointer("/content/text")
        .and_then(Value::as_str)
        .unwrap_or("");
    let events = match kind {
        "agent_message_chunk" if !text.is_empty() => {
            vec![TransportEvent::Text(text.to_string())]
        }
        "agent_message_chunk" => Vec::new(),
        // These frames are actions. A notice is not drawn in the transcript.
        "agent_thought_chunk"
        | "tool_call"
        | "tool_call_update"
        | "tool_call_content_chunk"
        | "plan"
        | "plan_update"
        | "usage_update" => {
            vec![TransportEvent::Activity(raw.to_string())]
        }
        "turn_completed" | "turn_complete" => {
            let mut out = Vec::new();
            if update.get("usage").is_some() {
                out.push(TransportEvent::Activity(raw.to_string()));
            }
            out.push(TransportEvent::TurnEnded);
            out
        }
        "session_info_update" => {
            let title = update
                .get("title")
                .or_else(|| update.pointer("/info/title"))
                .or_else(|| update.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(title) = title {
                vec![TransportEvent::TitleUpdated(title.to_string())]
            } else {
                Vec::new()
            }
        }
        "available_commands_update" | "commands_update" => {
            let cmds = parse_available_commands_update(&update);
            if cmds.is_empty() {
                Vec::new()
            } else {
                vec![TransportEvent::AvailableCommands(cmds)]
            }
        }
        "hook_execution"
        | "config_option_update"
        | "current_mode_update"
        | "mode_update"
        | "user_message_chunk" => Vec::new(),
        other => vec![TransportEvent::Notice(bounded_notice(&format!(
            "grok session update `{other}` is not projected (schema={})",
            frame_schema(&update)
        )))],
    };
    ParsedLine {
        conversation_id: session_id_of(value),
        events,
    }
}

/// Resolves the grok launcher. A missing binary is a hard error so the caller
/// keeps one command per turn instead of pretending a session exists.
pub fn resolve_grok_program() -> Result<PathBuf, String> {
    let home = crate::quota::utils::user_home_dir();
    let grok_user = home.join(".grok").join("bin").join("grok.exe");
    resolve_bin("grok", &[&grok_user.to_string_lossy()]).ok_or_else(|| {
        "grok is not installed; a lasting session cannot start without it".to_string()
    })
}

/// Lines a test session wrote, and the argv of the one process it spawned.
#[derive(Debug, Clone, Default)]
pub struct GrokRecord {
    inner: Arc<Mutex<GrokRecordState>>,
}

#[derive(Debug, Default)]
struct GrokRecordState {
    spawns: u32,
    args: Vec<String>,
    written: Vec<String>,
}

impl GrokRecord {
    fn new() -> Self {
        Self::default()
    }

    pub fn spawn_count(&self) -> u32 {
        self.inner.lock().map(|state| state.spawns).unwrap_or(0)
    }

    pub fn args(&self) -> Vec<String> {
        self.inner
            .lock()
            .map(|state| state.args.clone())
            .unwrap_or_default()
    }

    pub fn written(&self) -> Vec<String> {
        self.inner
            .lock()
            .map(|state| state.written.clone())
            .unwrap_or_default()
    }

    fn note_spawn(&self, args: &[String]) {
        if let Ok(mut state) = self.inner.lock() {
            state.spawns += 1;
            state.args = args.to_vec();
        }
    }

    fn note_written(&self, lines: &[String]) {
        if let Ok(mut state) = self.inner.lock() {
            state.written.extend(lines.iter().cloned());
        }
    }
}

/// One grok process on `agent stdio`. A second turn writes to that process.
pub struct GrokSession {
    controls: PersistentControls,
    program: Option<PathBuf>,
    probe: Box<dyn DriverProbe>,
    record: Option<GrokRecord>,
    child: Option<HiddenChild>,
    stdin: Option<Box<dyn Write + Send>>,
    reader: Option<JoinHandle<()>>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    responses: Arc<Mutex<VecDeque<Value>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    prompt_id: Arc<Mutex<Option<u64>>>,
    pending_available_commands: Arc<Mutex<Option<Vec<SlashCommandInfo>>>>,
    eof: Arc<AtomicBool>,
    stopping: bool,
    spawns: u32,
    next_id: u64,
}

impl GrokSession {
    pub fn new(controls: PersistentControls) -> Self {
        Self::with_probe(controls, None, Box::new(SystemDriverProbe))
    }

    pub fn with_probe(
        controls: PersistentControls,
        program: Option<PathBuf>,
        probe: Box<dyn DriverProbe>,
    ) -> Self {
        Self {
            controls,
            program,
            probe,
            record: None,
            child: None,
            stdin: None,
            reader: None,
            events: Arc::new(Mutex::new(VecDeque::new())),
            responses: Arc::new(Mutex::new(VecDeque::new())),
            ready: Arc::new(Condvar::new()),
            resume: Arc::new(Mutex::new(None)),
            prompt_id: Arc::new(Mutex::new(None)),
            pending_available_commands: Arc::new(Mutex::new(None)),
            eof: Arc::new(AtomicBool::new(false)),
            stopping: false,
            spawns: 0,
            next_id: 1,
        }
    }

    /// Records argv and session frames without starting a process.
    #[cfg(test)]
    pub fn recorded(controls: PersistentControls) -> (Self, GrokRecord) {
        let record = GrokRecord::new();
        let mut session = Self::with_probe(
            controls,
            Some(PathBuf::from("kite-recorded-grok")),
            Box::new(RecordedProbe),
        );
        session.record = Some(record.clone());
        (session, record)
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn provider_session_id(&self) -> Option<String> {
        self.resume.lock().ok().and_then(|handle| handle.clone())
    }

    fn stop_process(&mut self) {
        self.stopping = true;
        self.stdin = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
        }
    }

    fn fail_start(&mut self, reason: String) -> Result<(), String> {
        self.stop_process();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        if let Ok(mut handle) = self.resume.lock() {
            *handle = None;
        }
        Err(reason)
    }

    fn checked_launch(&self, spec: &TransportSpec) -> Result<(PathBuf, Vec<String>), String> {
        let declared = declaration(&spec.driver)
            .ok_or_else(|| format!("{} has no driver declaration in this build", spec.driver))?;
        if declared.driver != GROK_DRIVER {
            return Err(format!("{} does not speak the grok stdio wire", spec.driver));
        }
        let program = match self.program.clone() {
            Some(program) => program,
            None => resolve_grok_program()?,
        };
        verify_driver_version(GROK_DRIVER, &program, self.probe.as_ref())?;
        let args = grok_session_args(self.controls.permission_mode.as_deref());
        Ok((program, args))
    }

    fn spawn_recorded(&mut self, spec: &TransportSpec) -> Result<(), String> {
        let (_program, args) = self.checked_launch(spec)?;
        let record = self
            .record
            .clone()
            .ok_or_else(|| "the recorded grok session has no record".to_string())?;
        let session_id = spec
            .resume_handle
            .clone()
            .filter(|handle| !handle.trim().is_empty())
            .unwrap_or_else(|| "recorded-session".to_string());
        if let Ok(mut handle) = self.resume.lock() {
            *handle = Some(session_id);
        }
        record.note_spawn(&args);
        self.spawns += 1;
        self.stopping = false;
        self.eof.store(false, Ordering::SeqCst);
        Ok(())
    }

    fn write_raw(&mut self, frame: &str) -> Result<(), String> {
        let Some(stdin) = self.stdin.as_mut() else {
            return Err("the grok session has no open input".to_string());
        };
        stdin.write_all(frame.as_bytes()).map_err(|error| {
            format!("could not write the message to the grok session: {error}")
        })?;
        stdin.write_all(b"\n").map_err(|error| {
            format!("could not write the message to the grok session: {error}")
        })?;
        stdin
            .flush()
            .map_err(|error| format!("could not flush the grok session input: {error}"))
    }

    fn wait_response(&self, id: u64) -> Result<Value, String> {
        let deadline = Instant::now() + GROK_HANDSHAKE_TIMEOUT;
        let mut queue = self
            .responses
            .lock()
            .map_err(|_| "the session queue lock was poisoned".to_string())?;
        loop {
            if let Some(index) = queue.iter().position(|value| json_id(value) == Some(id)) {
                return Ok(queue.remove(index).expect("the matched response is present"));
            }
            if self.eof.load(Ordering::SeqCst) {
                return Err("the session ended before it answered".to_string());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(format!(
                    "the session did not answer within {} ms",
                    GROK_HANDSHAKE_TIMEOUT.as_millis()
                ));
            }
            let (next, _) = self
                .ready
                .wait_timeout(queue, deadline - now)
                .map_err(|_| "the session queue lock was poisoned".to_string())?;
            queue = next;
        }
    }

    fn open_session(&mut self, spec: &TransportSpec) -> Result<(), String> {
        let cwd = spec
            .working_directory
            .as_deref()
            .map(str::trim)
            .filter(|cwd| !cwd.is_empty())
            .unwrap_or(".");
        let init_id = self.alloc_id();
        self.write_raw(&grok_initialize_line(init_id))?;
        let initialized = self.wait_response(init_id)?;
        if initialized.get("error").is_some() {
            return Err(format!(
                "the grok session refused initialize: {}",
                rpc_error_text(&initialized)
            ));
        }
        let open_id = self.alloc_id();
        let open = if let Some(handle) = spec
            .resume_handle
            .as_deref()
            .map(str::trim)
            .filter(|handle| !handle.is_empty())
        {
            grok_session_load_line(open_id, handle, cwd)
        } else {
            grok_session_new_line(open_id, cwd)
        };
        self.write_raw(&open)?;
        let opened = self.wait_response(open_id)?;
        if opened.get("error").is_some() {
            return Err(format!(
                "the grok session refused to open: {}",
                rpc_error_text(&opened)
            ));
        }
        let session_id = session_id_of(&opened).or_else(|| {
            spec.resume_handle
                .as_deref()
                .map(str::trim)
                .filter(|handle| !handle.is_empty())
                .map(str::to_string)
        });
        let Some(session_id) = session_id else {
            return Err("the grok session did not return a session id".to_string());
        };
        if let Ok(mut handle) = self.resume.lock() {
            *handle = Some(session_id);
        }
        Ok(())
    }
}

impl fmt::Debug for GrokSession {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("GrokSession")
            .field("controls", &self.controls)
            .field("program", &self.program)
            .field("spawns", &self.spawns)
            .finish()
    }
}

impl SessionTransport for GrokSession {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if self.record.is_some() {
            return self.spawn_recorded(spec);
        }
        if let Some(reader) = self.reader.take() {
            if reader.is_finished() {
                // The process is gone; the handle is reaped below.
            } else if self.stopping {
                let _ = reader.join();
            } else {
                self.reader = Some(reader);
                return Err("the grok session already has a running process".to_string());
            }
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
        self.stdin = None;

        let (program, args) = self.checked_launch(spec)?;
        let args_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let cwd = spec.working_directory.as_deref().map(Path::new);
        let mut child = spawn_streaming_with_owned_env(&program, &args_refs, cwd, &spec.extra_env)
            .map_err(|error| {
            format!(
                "could not start the grok session with {}: {error}",
                program.display()
            )
        })?;
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err("the grok session started without a readable stdout".to_string());
        };
        let stderr = child.stderr.take();
        self.stdin = child.stdin.take();
        self.child = Some(child);
        self.events.lock().unwrap().clear();
        self.responses.lock().unwrap().clear();
        if let Ok(mut cmds) = self.pending_available_commands.lock() {
            *cmds = None;
        }
        self.eof.store(false, Ordering::SeqCst);
        self.stopping = false;
        self.next_id = 1;

        let events = Arc::clone(&self.events);
        let responses = Arc::clone(&self.responses);
        let ready = Arc::clone(&self.ready);
        let resume = Arc::clone(&self.resume);
        let prompt_id = Arc::clone(&self.prompt_id);
        let pending_available_commands = Arc::clone(&self.pending_available_commands);
        let eof = Arc::clone(&self.eof);
        self.reader = Some(std::thread::spawn(move || {
            read_grok_stdout_with_commands(
                stdout,
                events,
                responses,
                ready,
                resume,
                prompt_id,
                Some(pending_available_commands),
                eof,
            )
        }));
        if let Some(mut stderr) = stderr {
            std::thread::spawn(move || {
                let tail = Arc::new(Mutex::new(String::new()));
                read_tail(&mut stderr, tail);
            });
        }

        if let Err(reason) = self.open_session(spec) {
            return self.fail_start(reason);
        }
        self.spawns += 1;
        Ok(())
    }

    fn write_frame(&mut self, frame: &str) -> Result<(), String> {
        self.write_raw(frame.trim_end())
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        let session_id = self
            .provider_session_id()
            .ok_or_else(|| "the grok session has no id, so the message was not written".to_string())?;
        let lines = grok_turn_lines(&session_id, &self.controls, prompt, &mut self.next_id);
        let prompt_line_id = self.next_id.saturating_sub(1);
        if let Some(record) = &self.record {
            record.note_written(&lines);
            return Ok(());
        }
        if self.eof.load(Ordering::SeqCst) {
            return Err("the grok session ended before the message was written".to_string());
        }
        if let Ok(mut queue) = self.events.lock() {
            queue.clear();
        }
        if let Ok(mut id) = self.prompt_id.lock() {
            *id = Some(prompt_line_id);
        }
        for line in &lines {
            self.write_raw(line)?;
        }
        Ok(())
    }

    fn interrupt(&mut self) -> Result<(), String> {
        self.stop_process();
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        self.stop_process();
        Ok(())
    }

    fn spawn_count(&self) -> u32 {
        self.spawns
    }

    fn resume_handle(&self) -> Option<String> {
        self.provider_session_id()
    }

    fn drain(&mut self) -> Vec<TransportEvent> {
        let mut events = Vec::new();
        if let Ok(mut cmds) = self.pending_available_commands.lock() {
            if let Some(list) = cmds.take() {
                events.push(TransportEvent::AvailableCommands(list));
            }
        }
        if let Ok(mut queue) = self.events.lock() {
            events.extend(queue.drain(..));
        }
        let reader_finished = self.reader.as_ref().map(JoinHandle::is_finished).unwrap_or(false);
        if reader_finished && !self.stopping && self.eof.load(Ordering::SeqCst) {
            if let Some(mut child) = self.child.take() {
                let code = child.wait().ok();
                let error = match code {
                    Some(0) => None,
                    Some(other) => Some(format!("grok exited with code {other}")),
                    None => None,
                };
                events.push(TransportEvent::Exit { code, error });
            }
            self.reader = None;
            self.stdin = None;
        }
        events
    }

    fn is_alive(&self) -> bool {
        if self.spawns == 0 {
            return !self.stopping;
        }
        if self.stopping || self.eof.load(Ordering::SeqCst) {
            return false;
        }
        if self.record.is_some() {
            return true;
        }
        self.stdin.is_some()
            && !self
                .reader
                .as_ref()
                .map(JoinHandle::is_finished)
                .unwrap_or(false)
    }

    fn controls(&self) -> Option<PersistentControls> {
        Some(self.controls.clone())
    }

    fn update_controls(&mut self, next: &PersistentControls) -> bool {
        if self.spawns == 0 {
            self.controls = next.clone();
            return true;
        }
        if self.controls.permission_mode != next.permission_mode {
            return false;
        }
        self.controls.model = next.model.clone();
        self.controls.effort = next.effort.clone();
        true
    }
}

impl Drop for GrokSession {
    fn drop(&mut self) {
        self.stdin = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
        }
    }
}

#[cfg(test)]
#[derive(Debug)]
struct RecordedProbe;

#[cfg(test)]
impl DriverProbe for RecordedProbe {
    fn probe(
        &self,
        _driver: &str,
        _program: &Path,
        _evidence: &crate::chat::drivers::DriverVersion,
    ) -> Result<String, String> {
        Ok("grok 1.0.77 (50ca579fa996)".to_string())
    }
}

#[cfg(test)]
fn read_grok_stdout(
    stdout: Box<dyn Read + Send>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    responses: Arc<Mutex<VecDeque<Value>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    prompt_id: Arc<Mutex<Option<u64>>>,
    eof: Arc<AtomicBool>,
) {
    read_grok_stdout_with_commands(stdout, events, responses, ready, resume, prompt_id, None, eof);
}

fn read_grok_stdout_with_commands(
    stdout: Box<dyn Read + Send>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    responses: Arc<Mutex<VecDeque<Value>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    prompt_id: Arc<Mutex<Option<u64>>>,
    pending_available_commands: Option<Arc<Mutex<Option<Vec<SlashCommandInfo>>>>>,
    eof: Arc<AtomicBool>,
) {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                let current = prompt_id.lock().ok().and_then(|id| *id);
                let parsed = parse_grok_line(&line, current);
                if let Some(conversation) = parsed.conversation_id.clone() {
                    if let Ok(mut handle) = resume.lock() {
                        *handle = Some(conversation);
                    }
                }
                if let Ok(value) = serde_json::from_str::<Value>(line.trim()) {
                    if value.get("method").is_none()
                        && (value.get("result").is_some() || value.get("error").is_some())
                    {
                        if let Ok(mut queue) = responses.lock() {
                            queue.push_back(value);
                        }
                        ready.notify_all();
                    }
                }
                if current.is_some() {
                    if let Ok(mut queue) = events.lock() {
                        for event in parsed.events {
                            if matches!(
                                event,
                                TransportEvent::TurnEnded | TransportEvent::TurnFailed(_)
                            ) {
                                if let Ok(mut id) = prompt_id.lock() {
                                    *id = None;
                                }
                            }
                            push_bounded(&mut queue, event);
                        }
                    }
                } else if let Some(ref pending_cmds) = pending_available_commands {
                    for event in parsed.events {
                        if let TransportEvent::AvailableCommands(cmds) = event {
                            if let Ok(mut guard) = pending_cmds.lock() {
                                *guard = Some(cmds);
                            }
                        }
                    }
                }
            }
            Err(_) => break,
        }
    }
    eof.store(true, Ordering::SeqCst);
    ready.notify_all();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_grok_mux_defaults_true_and_disables_on_zero() {
        assert!(use_shared_grok_mux_from(None));
        assert!(use_shared_grok_mux_from(Some("")));
        assert!(use_shared_grok_mux_from(Some("1")));
        assert!(use_shared_grok_mux_from(Some("true")));
        assert!(!use_shared_grok_mux_from(Some("0")));
        assert!(!use_shared_grok_mux_from(Some(" 0 ")));
    }

    #[test]
    fn unprompted_session_load_replay_and_trailing_chunks_are_ignored_in_stdout_reader() {
        use std::io::Cursor;

        let replay_stream = [
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "grok-s-1",
                    "update": {
                        "sessionUpdate": "user_message_chunk",
                        "content": { "text": "Prior prompt" }
                    }
                }
            })
            .to_string(),
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "grok-s-1",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "text": "Prior reply M1" }
                    }
                }
            })
            .to_string(),
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "grok-s-1",
                    "update": {
                        "sessionUpdate": "agent_thought_chunk",
                        "content": { "text": "Prior thought" }
                    }
                }
            })
            .to_string(),
            serde_json::json!({
                "jsonrpc": "2.0",
                "id": 2,
                "result": { "sessionId": "grok-s-1" }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";

        let events = Arc::new(Mutex::new(VecDeque::new()));
        let responses = Arc::new(Mutex::new(VecDeque::new()));
        let ready = Arc::new(Condvar::new());
        let resume = Arc::new(Mutex::new(None));
        let prompt_id = Arc::new(Mutex::new(None));
        let eof = Arc::new(AtomicBool::new(false));

        read_grok_stdout(
            Box::new(Cursor::new(replay_stream.into_bytes())),
            Arc::clone(&events),
            Arc::clone(&responses),
            Arc::clone(&ready),
            Arc::clone(&resume),
            Arc::clone(&prompt_id),
            Arc::clone(&eof),
        );
        assert!(
            events.lock().unwrap().is_empty(),
            "session/load history replay must not enqueue events when no prompt is active"
        );

        let active_and_trailing = [
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "grok-s-1",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "text": "Fresh Turn 2 reply" }
                    }
                }
            })
            .to_string(),
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "grok-s-1",
                    "update": {
                        "sessionUpdate": "turn_completed"
                    }
                }
            })
            .to_string(),
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "grok-s-1",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "text": "Trailing stale update" }
                    }
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";

        *prompt_id.lock().unwrap() = Some(42);
        eof.store(false, Ordering::SeqCst);
        read_grok_stdout(
            Box::new(Cursor::new(active_and_trailing.into_bytes())),
            Arc::clone(&events),
            responses,
            ready,
            resume,
            prompt_id,
            eof,
        );

        let drained: Vec<TransportEvent> = events.lock().unwrap().drain(..).collect();
        assert_eq!(
            drained,
            vec![
                TransportEvent::Text("Fresh Turn 2 reply".to_string()),
                TransportEvent::TurnEnded,
            ]
        );
    }

    #[test]
    fn grok_session_info_update_emits_title_updated_only_when_non_empty() {
        let empty = parse_grok_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"g-1","update":{"sessionUpdate":"session_info_update"}}}"#,
            None,
        );
        assert!(empty.events.is_empty());

        let titled = parse_grok_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"g-1","update":{"sessionUpdate":"session_info_update","title":"  Fix OAuth Login  "}}}"#,
            None,
        );
        assert_eq!(titled.conversation_id.as_deref(), Some("g-1"));
        assert_eq!(
            titled.events,
            vec![TransportEvent::TitleUpdated("Fix OAuth Login".to_string())]
        );

        let nested = parse_grok_line(
            r#"{"jsonrpc":"2.0","method":"_x.ai/session/update","params":{"sessionId":"g-1","update":{"sessionUpdate":"session_info_update","info":{"title":"Grok Nested Title"}}}}"#,
            None,
        );
        assert_eq!(
            nested.events,
            vec![TransportEvent::TitleUpdated("Grok Nested Title".to_string())]
        );

        let named = parse_grok_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"g-1","update":{"sessionUpdate":"session_info_update","name":"Grok Name Title"}}}"#,
            None,
        );
        assert_eq!(
            named.events,
            vec![TransportEvent::TitleUpdated("Grok Name Title".to_string())]
        );
    }

    #[test]
    fn grok_available_commands_update_parses_populated_commands_and_buffers_pre_turn() {
        use std::io::Cursor;

        let populated = parse_grok_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"g-1","update":{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"compact","description":"Compact history","input":{"hint":"focus"}}]}}}"#,
            None,
        );
        let expected = vec![SlashCommandInfo {
            name: "/compact".to_string(),
            description: Some("Compact history".to_string()),
            input_hint: Some("focus".to_string()),
        }];
        assert_eq!(
            populated.events,
            vec![TransportEvent::AvailableCommands(expected.clone())]
        );

        let stream = format!(
            "{}\n",
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "g-1",
                    "update": {
                        "sessionUpdate": "available_commands_update",
                        "availableCommands": [
                            { "name": "compact", "description": "Compact history", "input": { "hint": "focus" } }
                        ]
                    }
                }
            })
        );
        let events = Arc::new(Mutex::new(VecDeque::new()));
        let responses = Arc::new(Mutex::new(VecDeque::new()));
        let ready = Arc::new(Condvar::new());
        let resume = Arc::new(Mutex::new(None));
        let prompt_id = Arc::new(Mutex::new(None));
        let pending_cmds = Arc::new(Mutex::new(None));
        let eof = Arc::new(AtomicBool::new(false));

        read_grok_stdout_with_commands(
            Box::new(Cursor::new(stream.into_bytes())),
            events,
            responses,
            ready,
            resume,
            prompt_id,
            Some(Arc::clone(&pending_cmds)),
            eof,
        );
        assert_eq!(pending_cmds.lock().unwrap().as_ref(), Some(&expected));
    }
}
