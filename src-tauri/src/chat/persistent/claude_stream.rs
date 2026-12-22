//! Persistent native Rust transport for Claude Code (`claude --output-format stream-json --input-format stream-json --verbose`).
//!
//! Communicates directly over NDJSON stdio without any Node/TypeScript sidecar,
//! handling bidirectional `control_request` / `control_response` handshakes,
//! live `set_model` / `set_permission_mode` / `interrupt` / `get_context_usage`
//! controls, user turn envelopes, streaming deltas, and CLI-initiated reverse
//! control requests (`can_use_tool`, `elicitation`, `hook_callback`).

use std::collections::VecDeque;
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::chat::runtime::bounded_notice;
use crate::chat::session::{SessionTransport, TransportEvent, TransportSpec};
use crate::chat::utils::{
    resolve_bin, user_home_dir, user_local_appdata_dir, user_roaming_appdata_dir,
};
use crate::hidden_exec::{spawn_streaming_with_owned_env, HiddenChild};

use super::antigravity::ParsedLine;
use super::controls::{frame_schema, push_bounded, read_tail, tail_detail, PersistentControls};

/// Canonical driver identifier for Claude Code sessions.
pub const CLAUDE_DRIVER: &str = "claude";

/// Maximum wait for the initial `initialize` control handshake before aborting spawn.
pub const CLAUDE_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Maximum wait for live mid-session control requests (`set_model`, `set_permission_mode`, `get_context_usage`).
pub const CLAUDE_CONTROL_TIMEOUT: Duration = Duration::from_secs(10);

/// Short wait for an `interrupt` control acknowledgement so cancellation stays responsive.
pub const CLAUDE_INTERRUPT_TIMEOUT: Duration = Duration::from_secs(2);

/// Default CLI permission mode when no override is configured.
pub const CLAUDE_DEFAULT_PERMISSION_MODE: &str = "default";

const MAX_PENDING_CONTROL_RESPONSES: usize = 256;

/// Launch-time boolean flags supported by `claude`'s `stream-json` stdio mode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeLaunchOptions {
    pub include_partial_messages: bool,
    pub replay_user_messages: bool,
}

impl Default for ClaudeLaunchOptions {
    fn default() -> Self {
        Self {
            include_partial_messages: true,
            replay_user_messages: false,
        }
    }
}

/// Correlated response to a client-sent `control_request`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeControlResponse {
    pub request_id: String,
    pub subtype: String,
    pub payload: Option<Value>,
    pub error: Option<String>,
}

impl ClaudeControlResponse {
    /// Returns `true` when the CLI acknowledged the request with `subtype == "success"`.
    pub fn is_success(&self) -> bool {
        self.subtype.eq_ignore_ascii_case("success") && self.error.is_none()
    }
}

/// CLI-initiated reverse `control_request` (for example `can_use_tool`, `elicitation`, or `hook_callback`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeInboundControlRequest {
    pub request_id: String,
    pub subtype: String,
    pub request: Value,
}

fn trimmed_non_empty(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|value| !value.is_empty())
}

/// Maps Kite permission modes onto `claude --permission-mode` / `set_permission_mode` values.
pub fn claude_permission_mode(mode: &str) -> &'static str {
    match mode.trim() {
        "readOnly" | "plan" => "plan",
        "acceptEdits" | "accept-edits" => "acceptEdits",
        "fullAccess" | "full-access" | "bypassPermissions" => "bypassPermissions",
        "dontAsk" => "dontAsk",
        "auto" => "auto",
        _ => CLAUDE_DEFAULT_PERMISSION_MODE,
    }
}

/// Builds argv for a persistent `claude` `stream-json` session using default launch options.
pub fn claude_session_args(
    controls: &PersistentControls,
    resume_handle: Option<&str>,
) -> Vec<String> {
    claude_session_args_with_options(controls, resume_handle, &ClaudeLaunchOptions::default())
}

/// Builds argv for a persistent `claude` `stream-json` session with explicit launch flags.
pub fn claude_session_args_with_options(
    controls: &PersistentControls,
    resume_handle: Option<&str>,
    options: &ClaudeLaunchOptions,
) -> Vec<String> {
    let mut args = vec![
        "--output-format".to_string(),
        "stream-json".to_string(),
        "--input-format".to_string(),
        "stream-json".to_string(),
        "--verbose".to_string(),
    ];
    if let Some(mode) = trimmed_non_empty(controls.permission_mode.as_deref()) {
        args.push("--permission-mode".to_string());
        args.push(claude_permission_mode(mode).to_string());
    }
    if let Some(model) = trimmed_non_empty(controls.model.as_deref()) {
        args.push("--model".to_string());
        args.push(model.to_string());
    }
    if let Some(handle) = trimmed_non_empty(resume_handle) {
        args.push("--resume".to_string());
        args.push(handle.to_string());
    }
    if options.include_partial_messages {
        args.push("--include-partial-messages".to_string());
    }
    if options.replay_user_messages {
        args.push("--replay-user-messages".to_string());
    }
    args
}

/// Resolves the `claude` CLI executable from `PATH` or standard user-local install paths.
pub fn resolve_claude_program() -> Result<PathBuf, String> {
    let roaming_npm = user_roaming_appdata_dir().join("npm").join("claude.cmd");
    let local_bin = user_home_dir().join(".local").join("bin").join("claude.exe");
    let claude_local = user_home_dir().join(".claude").join("local").join("claude.exe");
    let programs_claude = user_local_appdata_dir()
        .join("Programs")
        .join("claude")
        .join("claude.exe");
    let fallbacks = [
        roaming_npm.to_string_lossy().to_string(),
        local_bin.to_string_lossy().to_string(),
        claude_local.to_string_lossy().to_string(),
        programs_claude.to_string_lossy().to_string(),
    ];
    let fallback_refs: Vec<&str> = fallbacks.iter().map(String::as_str).collect();
    resolve_bin("claude", &fallback_refs).ok_or_else(|| {
        "Claude Code CLI (`claude`) is not installed; a lasting session cannot start without it"
            .to_string()
    })
}

/// Formats an outbound `control_request` envelope line.
pub fn claude_control_request_line(request_id: &str, request: Value) -> String {
    json!({
        "type": "control_request",
        "request_id": request_id,
        "request": request,
    })
    .to_string()
}

/// Formats the `initialize` control request sent right after spawning `claude`.
pub fn claude_initialize_line(request_id: &str) -> String {
    claude_control_request_line(request_id, json!({ "subtype": "initialize" }))
}

/// Formats a live `set_model` control request (`model: null` resets to CLI default).
pub fn claude_set_model_line(request_id: &str, model: Option<&str>) -> String {
    let model_val = trimmed_non_empty(model)
        .map(|value| json!(value))
        .unwrap_or(Value::Null);
    claude_control_request_line(
        request_id,
        json!({
            "subtype": "set_model",
            "model": model_val,
        }),
    )
}

/// Formats a live `set_permission_mode` control request.
pub fn claude_set_permission_mode_line(request_id: &str, mode: &str) -> String {
    claude_control_request_line(
        request_id,
        json!({
            "subtype": "set_permission_mode",
            "mode": claude_permission_mode(mode),
        }),
    )
}

/// Formats an `interrupt` control request to cancel the active turn cleanly.
pub fn claude_interrupt_line(request_id: &str) -> String {
    claude_control_request_line(request_id, json!({ "subtype": "interrupt" }))
}

/// Formats a `get_context_usage` control request to query active context window accounting.
pub fn claude_get_context_usage_line(request_id: &str) -> String {
    claude_control_request_line(request_id, json!({ "subtype": "get_context_usage" }))
}

/// Formats an outbound user turn envelope for `claude --input-format stream-json`.
pub fn claude_user_message_line(session_id: Option<&str>, prompt: &str) -> String {
    let sid = trimmed_non_empty(session_id).unwrap_or("");
    json!({
        "type": "user",
        "session_id": sid,
        "parent_tool_use_id": Value::Null,
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": prompt,
                }
            ],
        },
    })
    .to_string()
}

/// Formats a successful `control_response` replying to a CLI-initiated `control_request`.
pub fn claude_control_response_success(request_id: &str, response: Value) -> String {
    json!({
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": request_id,
            "response": response,
        },
    })
    .to_string()
}

/// Formats an error `control_response` replying to a CLI-initiated `control_request`.
pub fn claude_control_response_error(request_id: &str, error: &str) -> String {
    json!({
        "type": "control_response",
        "response": {
            "subtype": "error",
            "request_id": request_id,
            "error": error,
        },
    })
    .to_string()
}

/// Formats a `control_response` allowing a CLI `can_use_tool` permission prompt.
pub fn claude_can_use_tool_allow_line(
    request_id: &str,
    updated_input: Option<Value>,
    updated_permissions: Option<Value>,
) -> String {
    let mut payload = serde_json::Map::new();
    payload.insert("behavior".to_string(), json!("allow"));
    if let Some(input) = updated_input {
        payload.insert("updatedInput".to_string(), input);
    }
    if let Some(perms) = updated_permissions {
        payload.insert("updatedPermissions".to_string(), perms);
    }
    claude_control_response_success(request_id, Value::Object(payload))
}

/// Formats a `control_response` denying a CLI `can_use_tool` permission prompt.
pub fn claude_can_use_tool_deny_line(request_id: &str, message: &str, interrupt: bool) -> String {
    let mut payload = serde_json::Map::new();
    payload.insert("behavior".to_string(), json!("deny"));
    payload.insert("message".to_string(), json!(message));
    if interrupt {
        payload.insert("interrupt".to_string(), json!(true));
    }
    claude_control_response_success(request_id, Value::Object(payload))
}

/// Formats a `control_response` answering a CLI `elicitation` request (`accept`, `decline`, `cancel`).
pub fn claude_elicitation_response_line(
    request_id: &str,
    action: &str,
    content: Option<Value>,
) -> String {
    let mut payload = serde_json::Map::new();
    payload.insert("action".to_string(), json!(action));
    if let Some(body) = content {
        payload.insert("content".to_string(), body);
    }
    claude_control_response_success(request_id, Value::Object(payload))
}

fn json_id_string(id: &Value) -> Option<String> {
    if id.is_null() {
        return None;
    }
    if let Some(text) = id.as_str() {
        let trimmed = text.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_string());
    }
    if let Some(number) = id.as_u64() {
        return Some(number.to_string());
    }
    id.as_i64().map(|number| number.to_string())
}

fn extract_error_value(val: &Value) -> Option<String> {
    if let Some(text) = val.as_str() {
        let trimmed = text.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_string());
    }
    if let Some(msg) = val.get("message").and_then(Value::as_str) {
        let trimmed = msg.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_string());
    }
    (!val.is_null()).then(|| val.to_string())
}

fn session_id_of(value: &Value) -> Option<String> {
    [
        "/session_id",
        "/sessionId",
        "/response/response/session_id",
        "/response/response/sessionId",
        "/response/session_id",
        "/response/sessionId",
    ]
    .iter()
    .filter_map(|pointer| value.pointer(pointer).and_then(Value::as_str))
    .map(str::trim)
    .find(|candidate| !candidate.is_empty())
    .map(str::to_string)
}

/// Parses an inbound `control_response` frame from `claude` stdout.
pub fn parse_claude_control_response(value: &Value) -> Option<ClaudeControlResponse> {
    if value.get("type").and_then(Value::as_str) != Some("control_response") {
        return None;
    }
    let response = value.get("response")?;
    let request_id = response.get("request_id").and_then(json_id_string)?;
    let subtype = response
        .get("subtype")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("success")
        .to_string();
    let payload = response.get("response").cloned();
    let error = response.get("error").and_then(extract_error_value);
    Some(ClaudeControlResponse {
        request_id,
        subtype,
        payload,
        error,
    })
}

/// Parses a CLI-initiated reverse `control_request` (e.g. `can_use_tool`, `elicitation`, `hook_callback`).
pub fn parse_claude_inbound_control_request(value: &Value) -> Option<ClaudeInboundControlRequest> {
    if value.get("type").and_then(Value::as_str) != Some("control_request") {
        return None;
    }
    let request_id = value.get("request_id").and_then(json_id_string)?;
    let request = value.get("request")?.clone();
    let subtype = request
        .get("subtype")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    Some(ClaudeInboundControlRequest {
        request_id,
        subtype,
        request,
    })
}

/// Parses one NDJSON stdout line from `claude --output-format stream-json`.
pub fn parse_claude_stream_line(line: &str) -> ParsedLine {
    parse_claude_stream_line_with(line, false)
}

fn parse_claude_stream_line_with(line: &str, suppress_assistant_text: bool) -> ParsedLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ParsedLine::default();
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return ParsedLine {
            conversation_id: None,
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "claude wrote a non-JSON line (schema=non-json): {trimmed}"
            )))],
        };
    };

    let conversation_id = session_id_of(&value);
    let Some(msg_type) = value.get("type").and_then(Value::as_str) else {
        return ParsedLine {
            conversation_id,
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "claude sent an unknown frame (schema={})",
                frame_schema(&value)
            )))],
        };
    };

    let events = match msg_type {
        "system" => vec![TransportEvent::Activity(trimmed.to_string())],
        "stream_event" => parse_stream_event(trimmed, &value),
        "assistant" => parse_assistant_message(trimmed, &value, suppress_assistant_text),
        "user" => parse_user_message(trimmed, &value),
        "result" => parse_result_message(trimmed, &value),
        "control_request" => {
            if parse_claude_inbound_control_request(&value).is_some() {
                vec![TransportEvent::Activity(trimmed.to_string())]
            } else {
                vec![TransportEvent::Notice(bounded_notice(&format!(
                    "claude sent a malformed control_request (schema={})",
                    frame_schema(&value)
                )))]
            }
        }
        "control_response" | "keep_alive" => Vec::new(),
        "auth_status" | "tool_progress" | "tool_use_summary" | "rate_limit_event" => {
            vec![TransportEvent::Activity(trimmed.to_string())]
        }
        other => vec![TransportEvent::Notice(bounded_notice(&format!(
            "claude frame `{other}` is not recognized (schema={})",
            frame_schema(&value)
        )))],
    };

    ParsedLine {
        conversation_id,
        events,
    }
}

fn has_parent_tool_use_id(value: &Value) -> bool {
    trimmed_non_empty(value.get("parent_tool_use_id").and_then(Value::as_str)).is_some()
}

fn parse_stream_event(raw: &str, value: &Value) -> Vec<TransportEvent> {
    if has_parent_tool_use_id(value) {
        return vec![TransportEvent::Activity(raw.to_string())];
    }
    let Some(event) = value.get("event") else {
        return vec![TransportEvent::Notice(bounded_notice(&format!(
            "claude stream_event is missing event payload (schema={})",
            frame_schema(value)
        )))];
    };
    let Some(event_type) = event.get("type").and_then(Value::as_str) else {
        return vec![TransportEvent::Notice(bounded_notice(&format!(
            "claude stream_event is missing event type (schema={})",
            frame_schema(event)
        )))];
    };
    match event_type {
        "content_block_delta" => {
            let delta = event.get("delta").unwrap_or(&Value::Null);
            let delta_type = delta.get("type").and_then(Value::as_str).unwrap_or("");
            if delta_type == "text_delta" {
                let text = delta.get("text").and_then(Value::as_str).unwrap_or("");
                if text.is_empty() {
                    Vec::new()
                } else {
                    vec![TransportEvent::Text(text.to_string())]
                }
            } else {
                vec![TransportEvent::Activity(raw.to_string())]
            }
        }
        "content_block_start" => {
            let block = event.get("content_block").unwrap_or(&Value::Null);
            let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
            if block_type == "text" {
                let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                if text.is_empty() {
                    Vec::new()
                } else {
                    vec![TransportEvent::Text(text.to_string())]
                }
            } else {
                vec![TransportEvent::Activity(raw.to_string())]
            }
        }
        "message_start" | "message_delta" => {
            if event.get("usage").is_some() || event.pointer("/message/usage").is_some() {
                vec![TransportEvent::Activity(raw.to_string())]
            } else {
                Vec::new()
            }
        }
        "content_block_stop" | "message_stop" | "ping" => Vec::new(),
        _ => vec![TransportEvent::Activity(raw.to_string())],
    }
}

fn parse_assistant_message(
    raw: &str,
    value: &Value,
    suppress_assistant_text: bool,
) -> Vec<TransportEvent> {
    if has_parent_tool_use_id(value) {
        return vec![TransportEvent::Activity(raw.to_string())];
    }

    let mut events = Vec::new();
    let mut has_text_block = false;
    let mut has_non_text_block = false;

    if let Some(parts) = value.pointer("/message/content").and_then(Value::as_array) {
        for part in parts {
            let part_type = part.get("type").and_then(Value::as_str).unwrap_or("");
            if part_type == "text" {
                has_text_block = true;
                if !suppress_assistant_text {
                    if let Some(text) = part.get("text").and_then(Value::as_str) {
                        if !text.is_empty() {
                            events.push(TransportEvent::Text(text.to_string()));
                        }
                    }
                }
            } else if !part_type.is_empty() {
                has_non_text_block = true;
            }
        }
    }

    let has_usage_or_error = value.pointer("/message/usage").is_some()
        || value.get("usage").is_some()
        || value.get("error").is_some();

    if has_non_text_block || has_usage_or_error {
        if has_text_block {
            // Strip already-handled text blocks from the forwarded activity JSON so
            // downstream message handlers do not emit duplicate assistant deltas.
            let mut stripped = value.clone();
            if let Some(parts) = stripped
                .pointer_mut("/message/content")
                .and_then(Value::as_array_mut)
            {
                parts.retain(|part| part.get("type").and_then(Value::as_str) != Some("text"));
            }
            events.push(TransportEvent::Activity(stripped.to_string()));
        } else {
            events.push(TransportEvent::Activity(raw.to_string()));
        }
    }

    events
}

fn parse_user_message(raw: &str, value: &Value) -> Vec<TransportEvent> {
    let has_tool_result = value.get("tool_use_result").is_some()
        || value
            .pointer("/message/content")
            .and_then(Value::as_array)
            .is_some_and(|parts| {
                parts
                    .iter()
                    .any(|part| part.get("type").and_then(Value::as_str) == Some("tool_result"))
            });
    if has_parent_tool_use_id(value) || has_tool_result {
        vec![TransportEvent::Activity(raw.to_string())]
    } else {
        Vec::new()
    }
}

fn extract_result_error_detail(value: &Value, subtype: &str) -> String {
    if let Some(errors) = value.get("errors").and_then(Value::as_array) {
        let joined: Vec<&str> = errors
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .or_else(|| item.get("message").and_then(Value::as_str))
            })
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .collect();
        if !joined.is_empty() {
            return joined.join("; ");
        }
    }
    if let Some(detail) = value
        .pointer("/error/message")
        .or_else(|| value.get("error"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return detail.to_string();
    }
    if let Some(detail) = value
        .get("result")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return detail.to_string();
    }
    format!("claude ended the turn with subtype {subtype}")
}

fn parse_result_message(raw: &str, value: &Value) -> Vec<TransportEvent> {
    let mut events = Vec::new();
    if value.get("usage").is_some()
        || value.get("modelUsage").is_some()
        || value.get("total_cost_usd").is_some()
    {
        events.push(TransportEvent::Activity(crate::chat::runtime::context_pipeline::tag_claude_result_activity(raw, value)));
    }
    let subtype = value
        .get("subtype")
        .and_then(Value::as_str)
        .unwrap_or("success");
    let is_error = value
        .get("is_error")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || subtype.to_ascii_lowercase().starts_with("error")
        || subtype.eq_ignore_ascii_case("failed")
        || value
            .get("errors")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
    if is_error {
        let detail = extract_result_error_detail(value, subtype);
        events.push(TransportEvent::TurnFailed(bounded_notice(&detail)));
    } else {
        events.push(TransportEvent::TurnEnded);
    }
    events
}

/// Persistent `claude --output-format stream-json --input-format stream-json --verbose` transport.
pub struct ClaudeStreamSession {
    controls: PersistentControls,
    options: ClaudeLaunchOptions,
    program: Option<PathBuf>,
    child: Option<HiddenChild>,
    pub(super) stdin: Option<Box<dyn Write + Send>>,
    reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
    stderr_tail: Arc<Mutex<String>>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    control_responses: Arc<Mutex<VecDeque<ClaudeControlResponse>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    saw_stream_text_delta: Arc<AtomicBool>,
    pub(super) eof: Arc<AtomicBool>,
    pub(super) stopping: bool,
    spawns: u32,
    next_request_id: u64,
    handshake_timeout: Duration,
    pub(super) control_timeout: Duration,
    interrupt_timeout: Duration,
    pub(super) auto_query_context_usage: bool,
}

impl ClaudeStreamSession {
    /// Creates a new `ClaudeStreamSession` with default launch options.
    pub fn new(controls: PersistentControls) -> Self {
        let mut s = Self::with_options(controls, None, ClaudeLaunchOptions::default());
        s.auto_query_context_usage = true;
        s
    }

    /// Creates a `ClaudeStreamSession` with an explicit CLI executable override for tests or custom paths.
    pub fn with_program(controls: PersistentControls, program: Option<PathBuf>) -> Self {
        Self::with_options(controls, program, ClaudeLaunchOptions::default())
    }

    /// Creates a `ClaudeStreamSession` with explicit CLI executable and stream-json launch flags.
    pub fn with_options(
        controls: PersistentControls,
        program: Option<PathBuf>,
        options: ClaudeLaunchOptions,
    ) -> Self {
        Self {
            controls,
            options,
            program,
            child: None,
            stdin: None,
            reader: None,
            stderr_reader: None,
            stderr_tail: Arc::new(Mutex::new(String::new())),
            events: Arc::new(Mutex::new(VecDeque::new())),
            control_responses: Arc::new(Mutex::new(VecDeque::new())),
            ready: Arc::new(Condvar::new()),
            resume: Arc::new(Mutex::new(None)),
            saw_stream_text_delta: Arc::new(AtomicBool::new(false)),
            eof: Arc::new(AtomicBool::new(false)),
            stopping: false,
            spawns: 0,
            next_request_id: 1,
            handshake_timeout: CLAUDE_HANDSHAKE_TIMEOUT,
            control_timeout: CLAUDE_CONTROL_TIMEOUT,
            interrupt_timeout: CLAUDE_INTERRUPT_TIMEOUT,
            auto_query_context_usage: false,
        }
    }

    #[cfg(test)]
    fn with_pipes_for_test(
        controls: PersistentControls,
        stdin: Box<dyn Write + Send>,
        stdout: Box<dyn Read + Send>,
    ) -> Self {
        let mut session = Self::new(controls);
        session.auto_query_context_usage = false;
        session.stdin = Some(stdin);
        session.spawns = 1;
        session.handshake_timeout = Duration::from_secs(2);
        session.control_timeout = Duration::from_secs(2);
        session.interrupt_timeout = Duration::from_millis(250);

        let events = Arc::clone(&session.events);
        let control_responses = Arc::clone(&session.control_responses);
        let ready = Arc::clone(&session.ready);
        let resume = Arc::clone(&session.resume);
        let saw_stream_text_delta = Arc::clone(&session.saw_stream_text_delta);
        let eof = Arc::clone(&session.eof);
        session.reader = Some(std::thread::spawn(move || {
            read_claude_stdout(
                stdout,
                events,
                control_responses,
                ready,
                resume,
                saw_stream_text_delta,
                eof,
            )
        }));
        session
    }

    fn alloc_request_id(&mut self) -> String {
        let id = self.next_request_id;
        self.next_request_id += 1;
        format!("req_{id}")
    }

    fn write_raw(&mut self, frame: &str) -> Result<(), String> {
        let Some(stdin) = self.stdin.as_mut() else {
            return Err("the claude session has no open input".to_string());
        };
        stdin
            .write_all(frame.as_bytes())
            .map_err(|error| format!("could not write to the claude session: {error}"))?;
        stdin
            .write_all(b"\n")
            .map_err(|error| format!("could not write to the claude session: {error}"))?;
        stdin
            .flush()
            .map_err(|error| format!("could not flush the claude session input: {error}"))
    }

    fn wait_control_response(
        &self,
        request_id: &str,
        timeout: Duration,
    ) -> Result<ClaudeControlResponse, String> {
        let deadline = Instant::now() + timeout;
        let mut queue = self
            .control_responses
            .lock()
            .map_err(|_| "the claude control queue lock was poisoned".to_string())?;
        loop {
            if let Some(index) = queue.iter().position(|resp| resp.request_id == request_id) {
                return Ok(queue
                    .remove(index)
                    .expect("matched control response is present"));
            }
            if self.eof.load(Ordering::SeqCst) {
                return Err("the claude session ended before answering control request".to_string());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(format!(
                    "the claude session did not answer control request `{request_id}` within {} ms",
                    timeout.as_millis()
                ));
            }
            let (next, _) = self
                .ready
                .wait_timeout(queue, deadline - now)
                .map_err(|_| "the claude control queue lock was poisoned".to_string())?;
            queue = next;
        }
    }

    pub(super) fn send_control_request(
        &mut self,
        request: Value,
        timeout: Duration,
    ) -> Result<ClaudeControlResponse, String> {
        if self.eof.load(Ordering::SeqCst) {
            return Err("the claude session already ended".to_string());
        }
        let subtype = request
            .get("subtype")
            .and_then(Value::as_str)
            .unwrap_or("control")
            .to_string();
        let request_id = self.alloc_request_id();
        let line = claude_control_request_line(&request_id, request);
        self.write_raw(&line)?;
        let resp = self.wait_control_response(&request_id, timeout)?;
        if !resp.is_success() {
            let detail = resp
                .error
                .unwrap_or_else(|| format!("control subtype `{subtype}` returned `{}`", resp.subtype));
            return Err(format!("claude `{subtype}` failed: {detail}"));
        }
        Ok(resp)
    }

    fn initialize_session(&mut self) -> Result<(), String> {
        self.send_control_request(json!({ "subtype": "initialize" }), self.handshake_timeout)?;
        Ok(())
    }

    fn stop_process(&mut self) {
        self.stopping = true;
        self.stdin = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
        }
        if let Some(reader) = self.stderr_reader.take() {
            let _ = reader.join();
        }
        self.ready.notify_all();
    }

    fn fail_start(&mut self, reason: String) -> Result<(), String> {
        self.stop_process();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        if let Ok(mut handle) = self.resume.lock() {
            *handle = None;
        }
        let detail = self
            .stderr_tail
            .lock()
            .map(|tail| tail_detail(&tail))
            .unwrap_or_default();
        Err(format!("{reason}{detail}"))
    }
}

impl fmt::Debug for ClaudeStreamSession {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ClaudeStreamSession")
            .field("controls", &self.controls)
            .field("options", &self.options)
            .field("program", &self.program)
            .field("spawns", &self.spawns)
            .finish()
    }
}

impl SessionTransport for ClaudeStreamSession {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if let Some(reader) = self.reader.take() {
            if reader.is_finished() {
                let _ = reader.join();
            } else if self.stopping {
                let _ = reader.join();
            } else {
                self.reader = Some(reader);
                return Err("the claude session already has a running process".to_string());
            }
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
        if let Some(stderr_reader) = self.stderr_reader.take() {
            let _ = stderr_reader.join();
        }
        self.stdin = None;

        let driver = spec.driver.trim();
        if !driver.eq_ignore_ascii_case(CLAUDE_DRIVER) && !driver.eq_ignore_ascii_case("claude-code")
        {
            return Err(format!(
                "{} does not speak the claude stream-json wire",
                spec.driver
            ));
        }

        let program = match self.program.clone() {
            Some(path) => path,
            None => resolve_claude_program()?,
        };
        let args = claude_session_args_with_options(
            &self.controls,
            spec.resume_handle.as_deref(),
            &self.options,
        );
        let args_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let cwd = spec.working_directory.as_deref().map(Path::new);

        let mut child = spawn_streaming_with_owned_env(&program, &args_refs, cwd, &spec.extra_env)
            .map_err(|error| {
                format!(
                    "could not start the claude session with {}: {error}",
                    program.display()
                )
            })?;
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err("the claude session started without a readable stdout".to_string());
        };
        let stderr = child.stderr.take();

        self.stdin = child.stdin.take();
        self.child = Some(child);
        if let Ok(mut queue) = self.events.lock() {
            queue.clear();
        }
        if let Ok(mut responses) = self.control_responses.lock() {
            responses.clear();
        }
        if let Ok(mut tail) = self.stderr_tail.lock() {
            tail.clear();
        }
        if let Ok(mut handle) = self.resume.lock() {
            *handle = trimmed_non_empty(spec.resume_handle.as_deref()).map(str::to_string);
        }
        self.saw_stream_text_delta.store(false, Ordering::SeqCst);
        self.eof.store(false, Ordering::SeqCst);
        self.stopping = false;
        self.next_request_id = 1;

        let events = Arc::clone(&self.events);
        let control_responses = Arc::clone(&self.control_responses);
        let ready = Arc::clone(&self.ready);
        let resume = Arc::clone(&self.resume);
        let saw_stream_text_delta = Arc::clone(&self.saw_stream_text_delta);
        let eof = Arc::clone(&self.eof);
        self.reader = Some(std::thread::spawn(move || {
            read_claude_stdout(
                stdout,
                events,
                control_responses,
                ready,
                resume,
                saw_stream_text_delta,
                eof,
            )
        }));

        let tail = Arc::clone(&self.stderr_tail);
        self.stderr_reader = stderr.map(|mut pipe| {
            std::thread::spawn(move || read_tail(&mut pipe, tail))
        });

        if let Err(reason) = self.initialize_session() { return self.fail_start(reason); }
        if let Some(req) = crate::chat::runtime::context_pipeline::claude_background_compaction_request() { let _ = self.send_control_request(req, self.control_timeout); }
        self.spawns += 1;
        Ok(())
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        if self.eof.load(Ordering::SeqCst) {
            return Err("the claude session ended before the message was written".to_string());
        }
        self.saw_stream_text_delta.store(false, Ordering::SeqCst);
        let line = claude_user_message_line(self.resume_handle().as_deref(), prompt);
        self.write_raw(&line)
    }

    fn write_frame(&mut self, frame: &str) -> Result<(), String> {
        if self.eof.load(Ordering::SeqCst) {
            return Err("the claude session ended before the frame was written".to_string());
        }
        let trimmed = frame.trim_end();
        if trimmed.is_empty() {
            return Err("cannot write an empty frame to the claude session".to_string());
        }
        self.write_raw(trimmed)
    }

    fn interrupt(&mut self) -> Result<(), String> {
        if self.spawns == 0 || self.stopping || self.eof.load(Ordering::SeqCst) {
            return Ok(());
        }
        let request_id = self.alloc_request_id();
        let line = claude_interrupt_line(&request_id);
        self.write_raw(&line)?;
        match self.wait_control_response(&request_id, self.interrupt_timeout) {
            Ok(resp) if !resp.is_success() => Err(format!(
                "claude interrupt failed: {}",
                resp.error.unwrap_or(resp.subtype)
            )),
            Ok(_) => Ok(()),
            // Keep process alive even if interrupt acknowledgement arrives asynchronously as a result frame.
            Err(_) if !self.eof.load(Ordering::SeqCst) => Ok(()),
            Err(err) => Err(err),
        }
    }

    fn stop(&mut self) -> Result<(), String> {
        self.stop_process();
        Ok(())
    }

    fn spawn_count(&self) -> u32 {
        self.spawns
    }

    fn resume_handle(&self) -> Option<String> {
        self.resume.lock().ok().and_then(|handle| handle.clone())
    }

    fn drain(&mut self) -> Vec<TransportEvent> {
        let mut events: Vec<TransportEvent> = self
            .events
            .lock()
            .map(|mut queue| queue.drain(..).collect())
            .unwrap_or_default();
        self.maybe_attach_turn_end_context_usage(&mut events);

        let reader_finished = self
            .reader
            .as_ref()
            .map(JoinHandle::is_finished)
            .unwrap_or(false);
        if reader_finished && !self.stopping && self.eof.load(Ordering::SeqCst) {
            if let Some(mut child) = self.child.take() {
                let code = child.wait().ok();
                let tail = self
                    .stderr_tail
                    .lock()
                    .map(|tail| tail.clone())
                    .unwrap_or_default();
                let error = match code {
                    Some(0) => None,
                    Some(other) => Some(format!(
                        "claude exited with code {other}{}",
                        tail_detail(&tail)
                    )),
                    None => None,
                };
                events.push(TransportEvent::Exit { code, error });
            }
            self.reader = None;
            self.stdin = None;
            if let Some(reader) = self.stderr_reader.take() {
                let _ = reader.join();
            }
        }
        events
    }

    fn is_alive(&self) -> bool {
        if self.spawns == 0 {
            return !self.stopping;
        }
        !self.stopping
            && !self.eof.load(Ordering::SeqCst)
            && self.stdin.is_some()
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
        if !self.is_alive() {
            return false;
        }

        let current_model = trimmed_non_empty(self.controls.model.as_deref()).map(str::to_string);
        let next_model = trimmed_non_empty(next.model.as_deref()).map(str::to_string);
        if current_model != next_model {
            let model_val = next_model
                .as_deref()
                .map(|m| json!(m))
                .unwrap_or(Value::Null);
            if self
                .send_control_request(
                    json!({ "subtype": "set_model", "model": model_val }),
                    self.control_timeout,
                )
                .is_err()
            {
                return false;
            }
            self.controls.model = next.model.clone();
        }

        let current_mode = self
            .controls
            .permission_mode
            .as_deref()
            .and_then(|m| trimmed_non_empty(Some(m)))
            .map(claude_permission_mode);
        let next_mode = next
            .permission_mode
            .as_deref()
            .and_then(|m| trimmed_non_empty(Some(m)))
            .map(claude_permission_mode);
        if current_mode != next_mode {
            let effective = next_mode.unwrap_or(CLAUDE_DEFAULT_PERMISSION_MODE);
            if self
                .send_control_request(
                    json!({ "subtype": "set_permission_mode", "mode": effective }),
                    self.control_timeout,
                )
                .is_err()
            {
                return false;
            }
            self.controls.permission_mode = next.permission_mode.clone();
        }

        self.controls.effort = next.effort.clone();
        true
    }
}

impl Drop for ClaudeStreamSession {
    fn drop(&mut self) {
        self.stdin = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
        }
    }
}

fn push_control_response_bounded(
    queue: &mut VecDeque<ClaudeControlResponse>,
    response: ClaudeControlResponse,
) {
    if queue.len() >= MAX_PENDING_CONTROL_RESPONSES {
        queue.pop_front();
    }
    queue.push_back(response);
}

fn read_claude_stdout(
    stdout: Box<dyn Read + Send>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    control_responses: Arc<Mutex<VecDeque<ClaudeControlResponse>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    saw_stream_text_delta: Arc<AtomicBool>,
    eof: Arc<AtomicBool>,
) {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
                    if let Some(sid) = session_id_of(&value) {
                        if let Ok(mut handle) = resume.lock() {
                            *handle = Some(sid);
                        }
                    }
                    if let Some(ctrl_resp) = parse_claude_control_response(&value) {
                        if let Ok(mut queue) = control_responses.lock() {
                            push_control_response_bounded(&mut queue, ctrl_resp);
                        }
                        ready.notify_all();
                        continue;
                    }
                    let msg_type = value.get("type").and_then(Value::as_str);
                    if msg_type == Some("stream_event")
                        && value.pointer("/event/type").and_then(Value::as_str)
                            == Some("message_start")
                    {
                        saw_stream_text_delta.store(false, Ordering::SeqCst);
                    }
                    let suppress_assistant_text = msg_type == Some("assistant")
                        && saw_stream_text_delta.load(Ordering::SeqCst);
                    let parsed = parse_claude_stream_line_with(trimmed, suppress_assistant_text);
                    if msg_type == Some("stream_event")
                        && parsed
                            .events
                            .iter()
                            .any(|event| matches!(event, TransportEvent::Text(_)))
                    {
                        saw_stream_text_delta.store(true, Ordering::SeqCst);
                    } else if matches!(msg_type, Some("assistant" | "result")) {
                        saw_stream_text_delta.store(false, Ordering::SeqCst);
                    }
                    if let Ok(mut queue) = events.lock() {
                        for event in parsed.events {
                            push_bounded(&mut queue, event);
                        }
                    }
                } else {
                    let parsed = parse_claude_stream_line_with(trimmed, false);
                    if let Ok(mut queue) = events.lock() {
                        for event in parsed.events {
                            push_bounded(&mut queue, event);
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
    use std::io;
    use std::sync::mpsc::{self, Receiver, Sender};

    struct ChannelWriter(Sender<Vec<u8>>);

    impl Write for ChannelWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0
                .send(buf.to_vec())
                .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"))?;
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct ChannelReader {
        rx: Receiver<Vec<u8>>,
        buf: Vec<u8>,
        pos: usize,
    }

    impl ChannelReader {
        fn new(rx: Receiver<Vec<u8>>) -> Self {
            Self {
                rx,
                buf: Vec::new(),
                pos: 0,
            }
        }
    }

    impl Read for ChannelReader {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if out.is_empty() {
                return Ok(0);
            }
            while self.pos >= self.buf.len() {
                match self.rx.recv() {
                    Ok(chunk) => {
                        if !chunk.is_empty() {
                            self.buf = chunk;
                            self.pos = 0;
                            break;
                        }
                    }
                    Err(_) => return Ok(0),
                }
            }
            let available = self.buf.len() - self.pos;
            let count = available.min(out.len());
            out[..count].copy_from_slice(&self.buf[self.pos..self.pos + count]);
            self.pos += count;
            Ok(count)
        }
    }

    fn pipe_pair() -> (ChannelWriter, ChannelReader) {
        let (tx, rx) = mpsc::channel();
        (ChannelWriter(tx), ChannelReader::new(rx))
    }

    #[test]
    fn claude_session_args_builds_expected_flags_and_permission_modes() {
        let controls = PersistentControls {
            model: Some(" claude-sonnet-4-5 ".to_string()),
            effort: Some("high".to_string()),
            permission_mode: Some("readOnly".to_string()),
            orchestrator: None,
        };
        let args = claude_session_args(&controls, Some(" sess-42 "));
        assert_eq!(
            args,
            vec![
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                "plan",
                "--model",
                "claude-sonnet-4-5",
                "--resume",
                "sess-42",
                "--include-partial-messages",
            ]
        );

        let full_access = PersistentControls {
            model: None,
            effort: None,
            permission_mode: Some("fullAccess".to_string()),
            orchestrator: None,
        };
        let replay_args = claude_session_args_with_options(
            &full_access,
            None,
            &ClaudeLaunchOptions {
                include_partial_messages: false,
                replay_user_messages: true,
            },
        );
        assert_eq!(
            replay_args,
            vec![
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                "bypassPermissions",
                "--replay-user-messages",
            ]
        );
        assert_eq!(claude_permission_mode("acceptEdits"), "acceptEdits");
        assert_eq!(claude_permission_mode("dontAsk"), "dontAsk");
        assert_eq!(claude_permission_mode("auto"), "auto");
        assert_eq!(claude_permission_mode("unmapped"), "default");
    }

    #[test]
    fn outbound_control_request_frames_match_wire_contract() {
        let init: Value = serde_json::from_str(&claude_initialize_line("req_1")).unwrap();
        assert_eq!(
            init,
            json!({
                "type": "control_request",
                "request_id": "req_1",
                "request": { "subtype": "initialize" }
            })
        );

        let set_model: Value =
            serde_json::from_str(&claude_set_model_line("req_2", Some("claude-opus-4-1"))).unwrap();
        assert_eq!(
            set_model,
            json!({
                "type": "control_request",
                "request_id": "req_2",
                "request": { "subtype": "set_model", "model": "claude-opus-4-1" }
            })
        );

        let clear_model: Value =
            serde_json::from_str(&claude_set_model_line("req_3", Some("   "))).unwrap();
        assert_eq!(
            clear_model,
            json!({
                "type": "control_request",
                "request_id": "req_3",
                "request": { "subtype": "set_model", "model": null }
            })
        );

        let set_perm: Value =
            serde_json::from_str(&claude_set_permission_mode_line("req_4", "acceptEdits")).unwrap();
        assert_eq!(
            set_perm,
            json!({
                "type": "control_request",
                "request_id": "req_4",
                "request": { "subtype": "set_permission_mode", "mode": "acceptEdits" }
            })
        );

        let interrupt: Value = serde_json::from_str(&claude_interrupt_line("req_5")).unwrap();
        assert_eq!(
            interrupt,
            json!({
                "type": "control_request",
                "request_id": "req_5",
                "request": { "subtype": "interrupt" }
            })
        );

        let usage: Value = serde_json::from_str(&claude_get_context_usage_line("req_6")).unwrap();
        assert_eq!(
            usage,
            json!({
                "type": "control_request",
                "request_id": "req_6",
                "request": { "subtype": "get_context_usage" }
            })
        );
    }

    #[test]
    fn user_message_envelope_preserves_session_id_and_escapes_multiline_prompt() {
        let raw = claude_user_message_line(Some("sess-abc"), "line 1\nline 2");
        assert!(!raw.contains('\n'), "NDJSON frame must remain a single line");
        let parsed: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            parsed,
            json!({
                "type": "user",
                "session_id": "sess-abc",
                "parent_tool_use_id": null,
                "message": {
                    "role": "user",
                    "content": [{ "type": "text", "text": "line 1\nline 2" }]
                }
            })
        );
    }

    #[test]
    fn parse_system_init_captures_session_id_and_emits_activity() {
        let line = json!({
            "type": "system",
            "subtype": "init",
            "session_id": "claude-sess-77",
            "model": "claude-sonnet-4-5"
        })
        .to_string();
        let parsed = parse_claude_stream_line(&line);
        assert_eq!(parsed.conversation_id.as_deref(), Some("claude-sess-77"));
        assert_eq!(parsed.events, vec![TransportEvent::Activity(line)]);
    }

    #[test]
    fn parse_stream_event_deltas_and_tool_messages() {
        let text_delta = json!({
            "type": "stream_event",
            "session_id": "sess-1",
            "event": {
                "type": "content_block_delta",
                "index": 0,
                "delta": { "type": "text_delta", "text": "Hello " }
            }
        })
        .to_string();
        assert_eq!(
            parse_claude_stream_line(&text_delta).events,
            vec![TransportEvent::Text("Hello ".to_string())]
        );

        let thinking_delta = json!({
            "type": "stream_event",
            "event": {
                "type": "content_block_delta",
                "index": 0,
                "delta": { "type": "thinking_delta", "thinking": "Checking files" }
            }
        })
        .to_string();
        assert_eq!(
            parse_claude_stream_line(&thinking_delta).events,
            vec![TransportEvent::Activity(thinking_delta)]
        );

        let tool_start = json!({
            "type": "stream_event",
            "event": {
                "type": "content_block_start",
                "index": 1,
                "content_block": { "type": "tool_use", "id": "toolu_1", "name": "Read" }
            }
        })
        .to_string();
        assert_eq!(
            parse_claude_stream_line(&tool_start).events,
            vec![TransportEvent::Activity(tool_start)]
        );

        let tool_input_delta = json!({
            "type": "stream_event",
            "event": {
                "type": "content_block_delta",
                "index": 1,
                "delta": { "type": "input_json_delta", "partial_json": "{\"file_path\":" }
            }
        })
        .to_string();
        assert_eq!(
            parse_claude_stream_line(&tool_input_delta).events,
            vec![TransportEvent::Activity(tool_input_delta)]
        );

        let stop_marker = json!({
            "type": "stream_event",
            "event": { "type": "content_block_stop", "index": 1 }
        })
        .to_string();
        assert!(parse_claude_stream_line(&stop_marker).events.is_empty());

        let assistant_mixed = json!({
            "type": "assistant",
            "session_id": "sess-1",
            "message": {
                "role": "assistant",
                "content": [
                    { "type": "text", "text": "Final answer" },
                    { "type": "tool_use", "id": "toolu_2", "name": "Bash", "input": { "command": "ls" } }
                ]
            }
        })
        .to_string();
        let mixed_parsed = parse_claude_stream_line(&assistant_mixed);
        assert_eq!(mixed_parsed.events.len(), 2);
        assert_eq!(
            mixed_parsed.events[0],
            TransportEvent::Text("Final answer".to_string())
        );
        match &mixed_parsed.events[1] {
            TransportEvent::Activity(raw) => {
                let val: Value = serde_json::from_str(raw).unwrap();
                let content = val.pointer("/message/content").unwrap().as_array().unwrap();
                assert_eq!(content.len(), 1);
                assert_eq!(content[0]["type"], "tool_use");
            }
            other => panic!("expected Activity event, got {other:?}"),
        }

        let user_tool_result = json!({
            "type": "user",
            "message": {
                "role": "user",
                "content": [{ "type": "tool_result", "tool_use_id": "toolu_2", "content": "ok" }]
            }
        })
        .to_string();
        assert_eq!(
            parse_claude_stream_line(&user_tool_result).events,
            vec![TransportEvent::Activity(user_tool_result)]
        );

        let replayed_user = json!({
            "type": "user",
            "session_id": "sess-1",
            "message": {
                "role": "user",
                "content": [{ "type": "text", "text": "hi" }]
            }
        })
        .to_string();
        let replayed_parsed = parse_claude_stream_line(&replayed_user);
        assert_eq!(replayed_parsed.conversation_id.as_deref(), Some("sess-1"));
        assert!(replayed_parsed.events.is_empty());
    }

    #[test]
    fn parse_result_success_and_error_variants() {
        let ok_line = json!({
            "type": "result",
            "subtype": "success",
            "is_error": false,
            "session_id": "sess-9",
            "total_cost_usd": 0.012,
            "usage": { "input_tokens": 120, "output_tokens": 45 }
        })
        .to_string();
        let ok_parsed = parse_claude_stream_line(&ok_line);
        assert_eq!(ok_parsed.conversation_id.as_deref(), Some("sess-9"));
        let mut expected_val: Value = serde_json::from_str(&ok_line).unwrap();
        expected_val["billingOnly"] = json!(true);
        assert_eq!(
            ok_parsed.events,
            vec![
                TransportEvent::Activity(expected_val.to_string()),
                TransportEvent::TurnEnded,
            ]
        );

        let err_line = json!({
            "type": "result",
            "subtype": "error_during_execution",
            "is_error": true,
            "errors": ["sandbox denied write", "command aborted"]
        })
        .to_string();
        assert_eq!(
            parse_claude_stream_line(&err_line).events,
            vec![TransportEvent::TurnFailed(
                "sandbox denied write; command aborted".to_string()
            )]
        );

        let err_subtype_only = json!({
            "type": "result",
            "subtype": "error_max_turns",
            "result": "Reached max turns"
        })
        .to_string();
        assert_eq!(
            parse_claude_stream_line(&err_subtype_only).events,
            vec![TransportEvent::TurnFailed("Reached max turns".to_string())]
        );
    }

    #[test]
    fn reverse_control_request_preserves_request_id_and_formats_responses() {
        let can_use_tool = json!({
            "type": "control_request",
            "request_id": "cli_req_109",
            "request": {
                "subtype": "can_use_tool",
                "tool_name": "Bash",
                "input": { "command": "cargo test" },
                "tool_use_id": "toolu_99"
            }
        });
        let raw = can_use_tool.to_string();
        let parsed_req = parse_claude_inbound_control_request(&can_use_tool).unwrap();
        assert_eq!(parsed_req.request_id, "cli_req_109");
        assert_eq!(parsed_req.subtype, "can_use_tool");
        assert_eq!(
            parse_claude_stream_line(&raw).events,
            vec![TransportEvent::Activity(raw)]
        );

        let allow: Value = serde_json::from_str(&claude_can_use_tool_allow_line(
            "cli_req_109",
            Some(json!({ "command": "cargo test --lib" })),
            Some(json!([{ "type": "addRules", "behavior": "allow" }])),
        ))
        .unwrap();
        assert_eq!(
            allow,
            json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": "cli_req_109",
                    "response": {
                        "behavior": "allow",
                        "updatedInput": { "command": "cargo test --lib" },
                        "updatedPermissions": [{ "type": "addRules", "behavior": "allow" }]
                    }
                }
            })
        );

        let deny: Value = serde_json::from_str(&claude_can_use_tool_deny_line(
            "cli_req_109",
            "User denied tool execution",
            true,
        ))
        .unwrap();
        assert_eq!(
            deny,
            json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": "cli_req_109",
                    "response": {
                        "behavior": "deny",
                        "message": "User denied tool execution",
                        "interrupt": true
                    }
                }
            })
        );

        let elicitation: Value = serde_json::from_str(&claude_elicitation_response_line(
            "cli_req_110",
            "accept",
            Some(json!({ "answer": "yes" })),
        ))
        .unwrap();
        assert_eq!(
            elicitation,
            json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": "cli_req_110",
                    "response": {
                        "action": "accept",
                        "content": { "answer": "yes" }
                    }
                }
            })
        );

        let err_reply: Value = serde_json::from_str(&claude_control_response_error(
            "cli_req_111",
            "unsupported hook",
        ))
        .unwrap();
        assert_eq!(
            err_reply,
            json!({
                "type": "control_response",
                "response": {
                    "subtype": "error",
                    "request_id": "cli_req_111",
                    "error": "unsupported hook"
                }
            })
        );
    }

    #[test]
    fn live_bidirectional_control_protocol_over_pipes() {
        let (to_cli_writer, to_cli_reader) = pipe_pair();
        let (mut from_cli_writer, from_cli_reader) = pipe_pair();
        let captured_outbound = Arc::new(Mutex::new(Vec::<Value>::new()));
        let captured_clone = Arc::clone(&captured_outbound);

        let cli_thread = std::thread::spawn(move || {
            let mut reader = BufReader::new(to_cli_reader);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let frame: Value = serde_json::from_str(line.trim()).unwrap();
                        captured_clone.lock().unwrap().push(frame.clone());
                        let msg_type = frame.get("type").and_then(Value::as_str).unwrap_or("");
                        if msg_type == "control_request" {
                            let req_id = frame["request_id"].as_str().unwrap().to_string();
                            let subtype = frame["request"]["subtype"].as_str().unwrap();
                            match subtype {
                                "initialize" => {
                                    let reply = claude_control_response_success(
                                        &req_id,
                                        json!({ "commands": [] }),
                                    );
                                    writeln!(from_cli_writer, "{reply}").unwrap();
                                    let init = json!({
                                        "type": "system",
                                        "subtype": "init",
                                        "session_id": "claude-live-1"
                                    });
                                    writeln!(from_cli_writer, "{init}").unwrap();
                                }
                                "set_model" | "set_permission_mode" | "interrupt" => {
                                    let reply = claude_control_response_success(&req_id, json!({}));
                                    writeln!(from_cli_writer, "{reply}").unwrap();
                                }
                                "get_context_usage" => {
                                    let reply = claude_control_response_success(
                                        &req_id,
                                        json!({ "totalTokens": 1200, "maxTokens": 200000 }),
                                    );
                                    writeln!(from_cli_writer, "{reply}").unwrap();
                                }
                                _ => {}
                            }
                            from_cli_writer.flush().unwrap();
                        } else if msg_type == "user" {
                            let prompt_text = frame
                                .pointer("/message/content/0/text")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            if prompt_text == "ask permission" {
                                let req = json!({
                                    "type": "control_request",
                                    "request_id": "cli_perm_55",
                                    "request": {
                                        "subtype": "can_use_tool",
                                        "tool_name": "Write",
                                        "input": { "file_path": "a.txt" }
                                    }
                                });
                                writeln!(from_cli_writer, "{req}").unwrap();
                                from_cli_writer.flush().unwrap();
                            } else {
                                let delta = json!({
                                    "type": "stream_event",
                                    "session_id": "claude-live-1",
                                    "event": {
                                        "type": "content_block_delta",
                                        "index": 0,
                                        "delta": { "type": "text_delta", "text": "Chunked reply" }
                                    }
                                });
                                let assistant_summary = json!({
                                    "type": "assistant",
                                    "session_id": "claude-live-1",
                                    "message": {
                                        "role": "assistant",
                                        "content": [
                                            { "type": "text", "text": "Chunked reply" },
                                            { "type": "tool_use", "id": "t_1", "name": "Glob", "input": {} }
                                        ]
                                    }
                                });
                                let result = json!({
                                    "type": "result",
                                    "subtype": "success",
                                    "is_error": false,
                                    "session_id": "claude-live-1"
                                });
                                writeln!(from_cli_writer, "{delta}").unwrap();
                                writeln!(from_cli_writer, "{assistant_summary}").unwrap();
                                writeln!(from_cli_writer, "{result}").unwrap();
                                from_cli_writer.flush().unwrap();
                            }
                        } else if msg_type == "control_response" {
                            let result = json!({
                                "type": "result",
                                "subtype": "success",
                                "is_error": false,
                                "session_id": "claude-live-1"
                            });
                            writeln!(from_cli_writer, "{result}").unwrap();
                            from_cli_writer.flush().unwrap();
                        }
                    }
                }
            }
        });

        let mut session = ClaudeStreamSession::with_pipes_for_test(
            PersistentControls::default(),
            Box::new(to_cli_writer),
            Box::new(from_cli_reader),
        );

        session.initialize_session().unwrap();
        // Allow stdout reader to process the init line emitted right after control_response.
        let mut init_events = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            init_events.extend(session.drain());
            if session.resume_handle().as_deref() == Some("claude-live-1") && !init_events.is_empty()
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(session.resume_handle().as_deref(), Some("claude-live-1"));
        assert!(matches!(
            init_events.as_slice(),
            [TransportEvent::Activity(_)]
        ));

        session.write_turn("hello").unwrap();
        let mut turn_events = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            turn_events.extend(session.drain());
            if turn_events
                .iter()
                .any(|ev| matches!(ev, TransportEvent::TurnEnded))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        // Streamed text delta should suppress duplicate text from the trailing assistant message.
        assert_eq!(
            turn_events
                .iter()
                .filter(|ev| matches!(ev, TransportEvent::Text(_)))
                .count(),
            1
        );
        assert!(turn_events
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Text(t) if t == "Chunked reply")));
        assert!(turn_events
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Activity(raw) if raw.contains("tool_use"))));
        assert!(matches!(turn_events.last(), Some(TransportEvent::TurnEnded)));

        let next_controls = PersistentControls {
            model: Some("claude-opus-4-1".to_string()),
            effort: None,
            permission_mode: Some("acceptEdits".to_string()),
            orchestrator: None,
        };
        assert!(session.update_controls(&next_controls));
        assert_eq!(session.spawn_count(), 1);

        let context_usage = session.get_context_usage().unwrap();
        assert_eq!(context_usage["totalTokens"], 1200);

        session.interrupt().unwrap();
        assert!(session.is_alive());

        session.write_turn("ask permission").unwrap();
        let mut perm_events = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            perm_events.extend(session.drain());
            if !perm_events.is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(perm_events
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Activity(raw) if raw.contains("cli_perm_55"))));
        session
            .write_frame(&claude_can_use_tool_allow_line("cli_perm_55", None, None))
            .unwrap();

        let mut after_perm = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            after_perm.extend(session.drain());
            if after_perm
                .iter()
                .any(|ev| matches!(ev, TransportEvent::TurnEnded))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(matches!(after_perm.last(), Some(TransportEvent::TurnEnded)));

        session.stop().unwrap();
        cli_thread.join().unwrap();
        if let Some(reader) = session.reader.take() {
            reader.join().unwrap();
        }

        let outbound = captured_outbound.lock().unwrap();
        assert_eq!(outbound[0]["request"]["subtype"], "initialize");
        assert_eq!(outbound[1]["type"], "user");
        assert_eq!(outbound[1]["session_id"], "claude-live-1");
        assert_eq!(outbound[2]["request"]["subtype"], "set_model");
        assert_eq!(outbound[3]["request"]["subtype"], "set_permission_mode");
        assert_eq!(outbound[4]["request"]["subtype"], "get_context_usage");
        assert_eq!(outbound[5]["request"]["subtype"], "interrupt");
        assert_eq!(outbound[7]["type"], "control_response");
        assert_eq!(outbound[7]["response"]["request_id"], "cli_perm_55");
    }

    #[test]
    fn missing_binary_spawn_returns_error_without_incrementing_spawn_count() {
        let missing = std::env::temp_dir().join("kite-nonexistent-claude-bin-99999.exe");
        let mut session =
            ClaudeStreamSession::with_program(PersistentControls::default(), Some(missing));
        let spec = TransportSpec {
            session_id: "thread-1:1".to_string(),
            driver: CLAUDE_DRIVER.to_string(),
            working_directory: None,
            mode: crate::chat::session::SessionMode::Persistent,
            recipe_revision: None,
            resume_handle: None,
            extra_env: Vec::new(),
        };
        let err = session.spawn(&spec).unwrap_err();
        assert!(
            err.contains("could not start the claude session"),
            "unexpected spawn error: {err}"
        );
        assert_eq!(session.spawn_count(), 0);

        let wrong_spec = TransportSpec {
            driver: "grok".to_string(),
            ..spec
        };
        let driver_err = session.spawn(&wrong_spec).unwrap_err();
        assert!(driver_err.contains("does not speak the claude stream-json wire"));
    }
}
