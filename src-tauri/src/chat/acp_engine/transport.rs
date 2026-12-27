//! Generic JSON-RPC 2.0 ACP stdio session transport and pure wire helpers.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::chat::drivers::{evaluate_version, DriverVersion, Version};
use crate::chat::persistent::controls::{
    frame_schema, push_bounded, read_tail, tail_detail, PersistentControls,
};
use crate::chat::persistent::ParsedLine;
use crate::chat::runtime::bounded_notice;
use crate::chat::session::{
    parse_available_commands_update, SessionTransport, SlashCommandInfo, TransportEvent,
    TransportSpec,
};
use crate::chat::threads::sanitize_chat_text;
use crate::chat::utils::{resolve_agy_bin, resolve_bin, user_home_dir};
use crate::hidden_exec::{spawn_streaming_with_owned_env_and_strips, HiddenChild};

use super::dialect::{AcpDialectId, AcpRequestPresentation};
use super::spec::AcpLaunchSpec;

/// Default handshake timeout for `initialize`, `session/new`, and config RPCs.
pub const ACP_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Extended timeout for `session/load` because replaying long transcripts and
/// initializing configured MCP servers can legitimately exceed the 15s control RPC budget.
pub const ACP_SESSION_LOAD_TIMEOUT: Duration = Duration::from_secs(45);

/// Bounded best-effort wait for `session/close` when shutting down a multiplexed session.
pub const ACP_CLOSE_TIMEOUT: Duration = Duration::from_millis(750);

const MAX_PENDING_REVERSE_IDS: usize = 256;

/// Preserves exact JSON-RPC `id` wire representation (`String` vs `Number`) so
/// replies never coerce `"42"` into `42` or vice versa.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RpcId {
    Unsigned(u64),
    Signed(i64),
    String(String),
}

impl RpcId {
    /// Parses a JSON-RPC `id` field without coercing strings to numbers or numbers to strings.
    pub fn from_value(value: &Value) -> Option<Self> {
        let id = value.get("id")?;
        Self::from_id_field(id)
    }

    pub fn from_id_field(id: &Value) -> Option<Self> {
        if id.is_null() {
            return None;
        }
        if let Some(n) = id.as_u64() {
            return Some(Self::Unsigned(n));
        }
        if let Some(n) = id.as_i64() {
            return Some(Self::Signed(n));
        }
        let text = id.as_str()?.trim();
        if text.is_empty() {
            None
        } else {
            Some(Self::String(text.to_string()))
        }
    }

    /// Serializes back into the exact JSON value variant (`Number` or `String`).
    pub fn to_json_value(&self) -> Value {
        match self {
            Self::Unsigned(n) => json!(n),
            Self::Signed(n) => json!(n),
            Self::String(s) => json!(s),
        }
    }

    /// Human-readable correlation key for UI approval/request matching.
    pub fn as_display_string(&self) -> String {
        match self {
            Self::Unsigned(n) => n.to_string(),
            Self::Signed(n) => n.to_string(),
            Self::String(s) => s.clone(),
        }
    }
}

/// Formats an outbound JSON-RPC 2.0 request line.
pub fn format_rpc_line(id: u64, method: &str, params: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })
    .to_string()
}

/// Formats an outbound JSON-RPC 2.0 notification line (without `id`).
pub fn format_rpc_notification(method: &str, params: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
    })
    .to_string()
}

/// Formats a JSON-RPC 2.0 result reply preserving the exact original `id` JSON type.
pub fn format_rpc_result_reply(id: &RpcId, result: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id.to_json_value(),
        "result": result,
    })
    .to_string()
}

/// Formats a JSON-RPC 2.0 error reply preserving the exact original `id` JSON type.
pub fn format_rpc_error_reply(id: &RpcId, code: i64, message: &str) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id.to_json_value(),
        "error": {
            "code": code,
            "message": message,
        },
    })
    .to_string()
}

/// Formats an ACP `session/request_permission` reply preserving the exact JSON `id` type.
pub fn format_permission_reply(id: &RpcId, option_id: Option<&str>) -> String {
    let outcome = match option_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(opt) => json!({ "outcome": "selected", "optionId": opt }),
        None => json!({ "outcome": "cancelled" }),
    };
    format_rpc_result_reply(id, json!({ "outcome": outcome }))
}

/// Formats the ACP `initialize` request using the dialect's `clientCapabilities`.
pub fn format_initialize_line(id: u64, dialect: AcpDialectId) -> String {
    format_rpc_line(
        id,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": dialect.client_capabilities(),
        }),
    )
}

/// Formats an ACP `session/new` request (`{ cwd, mcpServers: [] }`).
pub fn format_session_new_line(id: u64, cwd: &str) -> String {
    format_rpc_line(
        id,
        "session/new",
        json!({
            "cwd": cwd,
            "mcpServers": [],
        }),
    )
}

/// Formats an ACP `session/load` request (`{ sessionId, cwd, mcpServers: [] }`).
pub fn format_session_load_line(id: u64, session_id: &str, cwd: &str) -> String {
    format_rpc_line(
        id,
        "session/load",
        json!({
            "sessionId": session_id,
            "cwd": cwd,
            "mcpServers": [],
        }),
    )
}

/// Formats an ACP `session/set_config_option` request (`wrapped = true` wraps `"value": { "value": v }`).
pub fn format_set_config_option_line(
    id: u64,
    session_id: &str,
    config_id: &str,
    value: &str,
    wrapped: bool,
) -> String {
    let encoded_value = if wrapped {
        json!({ "value": value })
    } else {
        json!(value)
    };
    format_rpc_line(
        id,
        "session/set_config_option",
        json!({
            "sessionId": session_id,
            "configId": config_id,
            "value": encoded_value,
        }),
    )
}

/// Formats an ACP `session/set_mode` request.
pub fn format_set_mode_line(id: u64, session_id: &str, mode_id: &str) -> String {
    format_rpc_line(
        id,
        "session/set_mode",
        json!({
            "sessionId": session_id,
            "modeId": mode_id,
        }),
    )
}

/// Formats an ACP `session/prompt` request.
pub fn format_prompt_line(id: u64, session_id: &str, prompt: &str) -> String {
    format_rpc_line(
        id,
        "session/prompt",
        json!({
            "sessionId": session_id,
            "prompt": [{ "type": "text", "text": prompt }],
        }),
    )
}

/// Formats an ACP `session/cancel` notification.
pub fn format_cancel_line(session_id: &str) -> String {
    format_rpc_notification("session/cancel", json!({ "sessionId": session_id }))
}

/// Formats an ACP `session/close` request.
pub fn format_close_line(id: u64, session_id: &str) -> String {
    format_rpc_line(id, "session/close", json!({ "sessionId": session_id }))
}

/// Extracts the exact JSON-RPC `id` as an [`RpcId`].
pub fn rpc_request_id_value(value: &Value) -> Option<RpcId> {
    RpcId::from_value(value)
}

/// Extracts the JSON-RPC `id` as a display string if non-null and non-empty.
pub fn rpc_request_id(value: &Value) -> Option<String> {
    RpcId::from_value(value).map(|id| id.as_display_string())
}

/// Extracts a numeric request/response id (`u64`) for outbound RPC correlation.
pub fn json_rpc_id_u64(value: &Value) -> Option<u64> {
    value.get("id").and_then(|id| {
        id.as_u64()
            .or_else(|| id.as_str().and_then(|text| text.trim().parse().ok()))
    })
}

/// Extracts the provider session identifier from standard ACP pointer locations.
pub fn session_id_of(value: &Value) -> Option<String> {
    [
        "/result/sessionId",
        "/result/session_id",
        "/params/sessionId",
        "/params/session_id",
        "/sessionId",
        "/session_id",
    ]
    .iter()
    .filter_map(|pointer| value.pointer(pointer).and_then(Value::as_str))
    .map(str::trim)
    .find(|candidate| !candidate.is_empty())
    .map(str::to_string)
}

/// Extracts a human-readable JSON-RPC error description.
pub fn rpc_error_text(value: &Value) -> String {
    value
        .get("error")
        .and_then(|error| {
            error
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| error.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| "no detail was reported".to_string())
}

/// Extracts assistant or thought chunk text from an ACP update payload.
pub fn extract_update_text(update: &Value) -> String {
    if let Some(text) = update
        .pointer("/content/text")
        .or_else(|| update.get("text"))
        .or_else(|| update.pointer("/delta/text"))
        .and_then(Value::as_str)
    {
        return text.to_string();
    }
    if let Some(parts) = update.get("content").and_then(Value::as_array) {
        let mut combined = String::new();
        for part in parts {
            let kind = part.get("type").and_then(Value::as_str).unwrap_or("text");
            if kind == "text" {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    combined.push_str(t);
                }
            }
        }
        return combined;
    }
    String::new()
}

/// Records an inbound reverse-request `RpcId` up to `MAX_PENDING_REVERSE_IDS`.
pub(crate) fn record_pending_reverse_id(pending: &mut HashMap<String, RpcId>, rpc_id: &RpcId) {
    if pending.len() >= MAX_PENDING_REVERSE_IDS {
        pending.clear();
    }
    pending.insert(rpc_id.as_display_string(), rpc_id.clone());
}

/// Ensures a reply frame written via `write_frame` preserves the exact original JSON `id` type
/// (`String` vs `Number`) recorded when the reverse request arrived.
pub fn normalize_reply_frame_id(frame: &str, pending_ids: &mut HashMap<String, RpcId>) -> String {
    let trimmed = frame.trim();
    let Ok(mut value) = serde_json::from_str::<Value>(trimmed) else {
        return trimmed.to_string();
    };
    let is_reply = value.get("method").is_none()
        && (value.get("result").is_some() || value.get("error").is_some());
    if !is_reply {
        return trimmed.to_string();
    }
    let Some(frame_id) = RpcId::from_value(&value) else {
        return trimmed.to_string();
    };
    if let Some(original) = pending_ids.remove(&frame_id.as_display_string()) {
        if original != frame_id {
            if let Some(obj) = value.as_object_mut() {
                obj.insert("id".to_string(), original.to_json_value());
            }
            return value.to_string();
        }
    }
    trimmed.to_string()
}

/// Output of parsing one ACP NDJSON line, including optional auto-replies and reverse request IDs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedAcpLine {
    pub conversation_id: Option<String>,
    pub events: Vec<TransportEvent>,
    pub auto_reply: Option<String>,
    pub reverse_request_id: Option<RpcId>,
}

impl ParsedAcpLine {
    pub fn into_parsed_line(self) -> ParsedLine {
        ParsedLine {
            conversation_id: self.conversation_id,
            events: self.events,
        }
    }
}

/// Normalizes a single ACP NDJSON stdout line according to `dialect` and active `prompt_id`.
pub fn parse_acp_line(
    line: &str,
    prompt_id: Option<u64>,
    dialect: AcpDialectId,
    provider_label: &str,
) -> ParsedAcpLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ParsedAcpLine::default();
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return ParsedAcpLine {
            conversation_id: None,
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "{provider_label} wrote a non-JSON line (schema=non-json): {trimmed}"
            )))],
            auto_reply: None,
            reverse_request_id: None,
        };
    };

    let session_id = session_id_of(&value);
    let method = value.get("method").and_then(Value::as_str);

    if method.is_none() && (value.get("result").is_some() || value.get("error").is_some()) {
        if prompt_id.is_some() && json_rpc_id_u64(&value) == prompt_id {
            return parse_prompt_response(&value, session_id, provider_label);
        }
        return ParsedAcpLine {
            conversation_id: session_id,
            events: Vec::new(),
            auto_reply: None,
            reverse_request_id: None,
        };
    }

    if let Some(m) = method {
        if dialect.is_session_update_method(m) {
            return parse_session_update(trimmed, &value, session_id, dialect, provider_label);
        }

        let params = value.get("params").unwrap_or(&Value::Null);
        let reverse_id = rpc_request_id_value(&value);
        match dialect.request_presentation(m, params) {
            AcpRequestPresentation::AutoAck { result } => {
                let auto_reply = reverse_id
                    .as_ref()
                    .map(|id| format_rpc_result_reply(id, result));
                return ParsedAcpLine {
                    conversation_id: session_id,
                    events: Vec::new(),
                    auto_reply,
                    reverse_request_id: None,
                };
            }
            AcpRequestPresentation::AutoReject { code, message } => {
                let auto_reply = reverse_id
                    .as_ref()
                    .map(|id| format_rpc_error_reply(id, code, message));
                return ParsedAcpLine {
                    conversation_id: session_id,
                    events: Vec::new(),
                    auto_reply,
                    reverse_request_id: None,
                };
            }
            AcpRequestPresentation::Approval { .. }
            | AcpRequestPresentation::Question { .. }
            | AcpRequestPresentation::Plan { .. }
            | AcpRequestPresentation::Elicitation { .. } => {
                return ParsedAcpLine {
                    conversation_id: session_id,
                    events: vec![TransportEvent::Activity(trimmed.to_string())],
                    auto_reply: None,
                    reverse_request_id: reverse_id,
                };
            }
            AcpRequestPresentation::Unhandled => {
                if let Some(id) = reverse_id {
                    let display = id.as_display_string();
                    return ParsedAcpLine {
                        conversation_id: session_id,
                        events: vec![TransportEvent::UnhandledRequest { id: display }],
                        auto_reply: None,
                        reverse_request_id: Some(id),
                    };
                }
            }
        }
    }

    ParsedAcpLine {
        conversation_id: session_id,
        events: vec![TransportEvent::Notice(bounded_notice(&format!(
            "{provider_label} sent an unknown frame (schema={})",
            frame_schema(&value)
        )))],
        auto_reply: None,
        reverse_request_id: None,
    }
}

fn parse_prompt_response(
    value: &Value,
    session_id: Option<String>,
    provider_label: &str,
) -> ParsedAcpLine {
    if value.get("error").is_some() {
        return ParsedAcpLine {
            conversation_id: session_id,
            events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                "{provider_label} reported an error: {}",
                rpc_error_text(value)
            )))],
            auto_reply: None,
            reverse_request_id: None,
        };
    }

    let mut events = Vec::new();
    if let Some(usage) = value.pointer("/result/usage").filter(|u| {
        u.is_object()
            && (u.get("inputTokens").is_some()
                || u.get("input_tokens").is_some()
                || u.get("outputTokens").is_some()
                || u.get("output_tokens").is_some()
                || u.get("used").is_some())
    }) {
        events.push(TransportEvent::Activity(
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": session_id.clone().unwrap_or_default(),
                    "update": {
                        "sessionUpdate": "usage_update",
                        "usage": usage,
                    }
                }
            })
            .to_string(),
        ));
    }

    if let Some(stop_reason) = value
        .pointer("/result/stopReason")
        .and_then(Value::as_str)
        .map(str::trim)
    {
        if stop_reason.eq_ignore_ascii_case("error") || stop_reason.eq_ignore_ascii_case("failed") {
            let detail = value
                .pointer("/result/error/message")
                .or_else(|| value.pointer("/result/error"))
                .or_else(|| value.pointer("/result/message"))
                .and_then(Value::as_str)
                .unwrap_or("turn ended with an error");
            return ParsedAcpLine {
                conversation_id: session_id,
                events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                    "{provider_label}: {detail}"
                )))],
                auto_reply: None,
                reverse_request_id: None,
            };
        }
        if !stop_reason.is_empty()
            && !matches!(
                stop_reason.to_ascii_lowercase().as_str(),
                "end_turn" | "stop" | "stopped" | "completed" | "cancelled"
            )
        {
            events.push(TransportEvent::Notice(bounded_notice(&format!(
                "{provider_label} stopped: {stop_reason}"
            ))));
        }
    }

    events.push(TransportEvent::TurnEnded);
    ParsedAcpLine {
        conversation_id: session_id,
        events,
        auto_reply: None,
        reverse_request_id: None,
    }
}

fn parse_session_update(
    raw: &str,
    value: &Value,
    session_id: Option<String>,
    dialect: AcpDialectId,
    provider_label: &str,
) -> ParsedAcpLine {
    let update = value
        .pointer("/params/update")
        .unwrap_or_else(|| value.get("params").unwrap_or(&Value::Null));
    let kind = update
        .get("sessionUpdate")
        .or_else(|| update.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");

    let events = match kind {
        "agent_message_chunk" | "content_delta" => {
            let text = extract_update_text(update);
            let clean = if matches!(dialect, AcpDialectId::Antigravity) {
                sanitize_chat_text(&text)
            } else {
                text
            };
            if clean.is_empty() {
                Vec::new()
            } else {
                vec![TransportEvent::Text(clean)]
            }
        }
        "tool_call" | "tool_call_update" | "tool_call_content_chunk" => {
            let normalized = dialect.normalize_tool_update(update);
            if &normalized != update {
                let mut rewritten = value.clone();
                if let Some(params) = rewritten.get_mut("params").and_then(Value::as_object_mut) {
                    if params.contains_key("update") {
                        params.insert("update".to_string(), normalized);
                    }
                }
                vec![TransportEvent::Activity(rewritten.to_string())]
            } else {
                vec![TransportEvent::Activity(raw.to_string())]
            }
        }
        "agent_thought_chunk" | "thought_delta" | "plan" | "plan_update" | "plan_removed" | "usage_update" => {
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
        "turn_failed" | "error" => {
            let reason = update
                .pointer("/error/message")
                .or_else(|| update.get("error"))
                .or_else(|| update.get("message"))
                .or_else(|| update.get("reason"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("turn failed");
            vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                "{provider_label}: {reason}"
            )))]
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
            let cmds = parse_available_commands_update(update);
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
        | "user_message_chunk"
        | "session_notification" => Vec::new(),
        other => vec![TransportEvent::Notice(bounded_notice(&format!(
            "{provider_label} session update `{other}` is not projected (schema={})",
            frame_schema(update)
        )))],
    };

    ParsedAcpLine {
        conversation_id: session_id,
        events,
        auto_reply: None,
        reverse_request_id: None,
    }
}

/// Validates a driver's raw version probe output against `spec.min_version`.
pub fn verify_acp_version(spec: &AcpLaunchSpec, raw_output: &str) -> Result<Option<Version>, String> {
    let Some(min_ver) = spec.min_semver() else {
        return Ok(None);
    };
    let evidence = DriverVersion {
        probe_args: spec.version_args.to_vec(),
        observed: min_ver,
        minimum: min_ver,
        fixture: "",
    };
    evaluate_version(raw_output, &evidence)
        .map(Some)
        .map_err(|reason| format!("{} version check failed: {reason}", spec.id))
}

/// Resolves the CLI executable for an [`AcpLaunchSpec`].
pub fn resolve_acp_program(spec: &AcpLaunchSpec) -> Result<PathBuf, String> {
    match spec.id {
        "antigravity" => resolve_agy_bin().ok_or_else(|| {
            "Antigravity CLI (agy) is not installed; an ACP session cannot start without it"
                .to_string()
        }),
        "grok" => {
            let home = user_home_dir();
            let fallback = home.join(".grok").join("bin").join("grok.exe");
            let fallback_str = fallback.to_string_lossy().to_string();
            resolve_bin("grok", &[&fallback_str]).ok_or_else(|| {
                "grok is not installed; an ACP session cannot start without it".to_string()
            })
        }
        _ => resolve_bin(spec.command, &[]).ok_or_else(|| {
            format!(
                "{} ({}) is not installed; an ACP session cannot start without it",
                spec.display_name, spec.command
            )
        }),
    }
}

/// Builds the child environment for spawning `spec`, neutralizing any inherited parent
/// environment variable listed in `spec.env_to_strip`.
pub(crate) fn launch_env_with_strip_overrides(
    spec: &AcpLaunchSpec,
    extra_env: &[(String, String)],
) -> Vec<(String, String)> {
    let mut env = spec.build_env(extra_env);
    for stripped in spec.env_to_strip {
        if std::env::var_os(stripped).is_some() {
            env.push(((*stripped).to_string(), String::new()));
        }
    }
    env
}

/// Duplex streams and lifecycle handle returned by [`AcpProcessSpawner`].
pub struct SpawnedAcpProcess {
    pub stdin: Box<dyn Write + Send>,
    pub stdout: Box<dyn Read + Send>,
    pub stderr: Option<Box<dyn Read + Send>>,
    pub child: Option<HiddenChild>,
    pub killer: Option<Box<dyn FnMut() + Send>>,
}

/// Spawning abstraction enabling deterministic in-memory unit tests alongside real processes.
pub trait AcpProcessSpawner: Send + Sync + fmt::Debug {
    fn spawn(
        &self,
        program: &Path,
        args: &[String],
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
    ) -> Result<SpawnedAcpProcess, String>;

    /// Spawns with explicit environment variable removal when supported by the OS layer.
    fn spawn_with_strips(
        &self,
        program: &Path,
        args: &[String],
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
        _strip_keys: &[&str],
    ) -> Result<SpawnedAcpProcess, String> {
        self.spawn(program, args, cwd, extra_env)
    }
}

/// Production spawner backed by [`spawn_streaming_with_owned_env_and_strips`].
#[derive(Debug, Default)]
pub struct RealAcpProcessSpawner;

impl AcpProcessSpawner for RealAcpProcessSpawner {
    fn spawn(
        &self,
        program: &Path,
        args: &[String],
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
    ) -> Result<SpawnedAcpProcess, String> {
        self.spawn_with_strips(program, args, cwd, extra_env, &[])
    }

    fn spawn_with_strips(
        &self,
        program: &Path,
        args: &[String],
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
        strip_keys: &[&str],
    ) -> Result<SpawnedAcpProcess, String> {
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let mut child =
            spawn_streaming_with_owned_env_and_strips(program, &arg_refs, cwd, extra_env, strip_keys)
                .map_err(|err| format!("could not start ACP session with {}: {err}", program.display()))?;
        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill();
            return Err("ACP process started without writable stdin".to_string());
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err("ACP process started without readable stdout".to_string());
        };
        let stderr = child.stderr.take();
        Ok(SpawnedAcpProcess {
            stdin,
            stdout,
            stderr,
            child: Some(child),
            killer: None,
        })
    }
}

pub(crate) fn extract_config_options_snapshot(value: &Value) -> Option<(Vec<String>, Vec<String>)> {
    let options = value
        .pointer("/result/configOptions")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())?;
    let mut models = Vec::new();
    let mut thought_levels = Vec::new();
    for opt in options {
        let Some(opt_id) = opt.get("id").and_then(Value::as_str) else {
            continue;
        };
        let target = match opt_id {
            "model" => &mut models,
            "thought_level" | "reasoning_effort" => &mut thought_levels,
            _ => continue,
        };
        if let Some(entries) = opt.get("options").and_then(Value::as_array) {
            for entry in entries {
                if let Some(val) = entry
                    .get("value")
                    .or_else(|| entry.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    target.push(val.to_string());
                }
            }
        }
    }
    Some((models, thought_levels))
}

fn trimmed_control(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

pub(crate) fn write_line_to_writer(
    writer: &Mutex<Option<Box<dyn Write + Send>>>,
    frame: &str,
    label: &str,
) -> Result<(), String> {
    let mut guard = writer
        .lock()
        .map_err(|_| format!("the {label} acp stdin lock was poisoned"))?;
    let Some(stdin) = guard.as_mut() else {
        return Err(format!("the {label} acp session has no open stdin"));
    };
    let payload = frame.trim_end();
    stdin
        .write_all(payload.as_bytes())
        .and_then(|_| stdin.write_all(b"\n"))
        .and_then(|_| stdin.flush())
        .map_err(|err| format!("could not write to {label} acp session: {err}"))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn read_acp_stdout(
    stdout: Box<dyn Read + Send>,
    writer: Arc<Mutex<Option<Box<dyn Write + Send>>>>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    responses: Arc<Mutex<VecDeque<Value>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    in_flight_prompt_id: Arc<Mutex<Option<u64>>>,
    pending_reverse_ids: Arc<Mutex<HashMap<String, RpcId>>>,
    pending_available_commands: Arc<Mutex<Option<Vec<SlashCommandInfo>>>>,
    eof: Arc<AtomicBool>,
    dialect: AcpDialectId,
    provider_label: &'static str,
) {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                let current_prompt = in_flight_prompt_id.lock().ok().and_then(|id| *id);
                let parsed = parse_acp_line(&line, current_prompt, dialect, provider_label);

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

                if let Some(ref reverse_id) = parsed.reverse_request_id {
                    if let Ok(mut map) = pending_reverse_ids.lock() {
                        record_pending_reverse_id(&mut map, reverse_id);
                    }
                }

                if let Some(ref auto_reply) = parsed.auto_reply {
                    let _ = write_line_to_writer(&writer, auto_reply, provider_label);
                }

                if current_prompt.is_some() {
                    if let Ok(mut queue) = events.lock() {
                        for event in parsed.events {
                            if matches!(
                                event,
                                TransportEvent::TurnEnded | TransportEvent::TurnFailed(_)
                            ) {
                                if let Ok(mut id) = in_flight_prompt_id.lock() {
                                    *id = None;
                                }
                            }
                            push_bounded(&mut queue, event);
                        }
                    }
                } else {
                    // Outside an active turn (including during `session/load` history replay),
                    // suppress `session/update` frames except `available_commands_update`, and
                    // reply to any unmapped reverse request so the child never blocks.
                    for ev in &parsed.events {
                        if let TransportEvent::AvailableCommands(cmds) = ev {
                            if let Ok(mut pending) = pending_available_commands.lock() {
                                *pending = Some(cmds.clone());
                            }
                        }
                    }
                    let has_unhandled = parsed
                        .events
                        .iter()
                        .any(|ev| matches!(ev, TransportEvent::UnhandledRequest { .. }));
                    if has_unhandled {
                        if let Some(ref rev_id) = parsed.reverse_request_id {
                            if let Ok(mut map) = pending_reverse_ids.lock() {
                                map.remove(&rev_id.as_display_string());
                            }
                            let reply = format_rpc_error_reply(rev_id, -32601, "method not handled");
                            let _ = write_line_to_writer(&writer, &reply, provider_label);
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

/// Isolated 1-process-per-session generic ACP transport implementing [`SessionTransport`].
pub struct GenericAcpSession {
    spec: &'static AcpLaunchSpec,
    controls: PersistentControls,
    applied_controls: PersistentControls,
    program: Option<PathBuf>,
    spawner: Arc<dyn AcpProcessSpawner>,
    child: Option<HiddenChild>,
    killer: Option<Box<dyn FnMut() + Send>>,
    writer: Arc<Mutex<Option<Box<dyn Write + Send>>>>,
    reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
    stderr_tail: Arc<Mutex<String>>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    responses: Arc<Mutex<VecDeque<Value>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    in_flight_prompt_id: Arc<Mutex<Option<u64>>>,
    pending_reverse_ids: Arc<Mutex<HashMap<String, RpcId>>>,
    pending_available_commands: Arc<Mutex<Option<Vec<SlashCommandInfo>>>>,
    available_models: Vec<String>,
    available_thought_levels: Option<Vec<String>>,
    eof: Arc<AtomicBool>,
    stopping: bool,
    exit_emitted: bool,
    spawns: u32,
    next_id: u64,
}

impl GenericAcpSession {
    pub fn new(spec: &'static AcpLaunchSpec, controls: PersistentControls) -> Self {
        Self::with_spawner(spec, controls, None, Arc::new(RealAcpProcessSpawner))
    }

    pub fn with_program(
        spec: &'static AcpLaunchSpec,
        controls: PersistentControls,
        program: Option<PathBuf>,
    ) -> Self {
        Self::with_spawner(spec, controls, program, Arc::new(RealAcpProcessSpawner))
    }

    pub fn with_spawner(
        spec: &'static AcpLaunchSpec,
        controls: PersistentControls,
        program: Option<PathBuf>,
        spawner: Arc<dyn AcpProcessSpawner>,
    ) -> Self {
        Self {
            spec,
            applied_controls: controls.clone(),
            controls,
            program,
            spawner,
            child: None,
            killer: None,
            writer: Arc::new(Mutex::new(None)),
            reader: None,
            stderr_reader: None,
            stderr_tail: Arc::new(Mutex::new(String::new())),
            events: Arc::new(Mutex::new(VecDeque::new())),
            responses: Arc::new(Mutex::new(VecDeque::new())),
            ready: Arc::new(Condvar::new()),
            resume: Arc::new(Mutex::new(None)),
            in_flight_prompt_id: Arc::new(Mutex::new(None)),
            pending_reverse_ids: Arc::new(Mutex::new(HashMap::new())),
            pending_available_commands: Arc::new(Mutex::new(None)),
            available_models: Vec::new(),
            available_thought_levels: None,
            eof: Arc::new(AtomicBool::new(false)),
            stopping: false,
            exit_emitted: false,
            spawns: 0,
            next_id: 1,
        }
    }

    pub fn spec(&self) -> &'static AcpLaunchSpec {
        self.spec
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn provider_session_id(&self) -> Option<String> {
        self.resume.lock().ok().and_then(|handle| handle.clone())
    }

    fn write_raw(&self, frame: &str) -> Result<(), String> {
        write_line_to_writer(&self.writer, frame, self.spec.id)
    }

    fn wait_response(&self, id: u64) -> Result<Value, String> {
        self.wait_response_with_timeout(id, ACP_HANDSHAKE_TIMEOUT)
    }

    fn wait_response_with_timeout(&self, id: u64, timeout: Duration) -> Result<Value, String> {
        let deadline = Instant::now() + timeout;
        let mut queue = self
            .responses
            .lock()
            .map_err(|_| "the session queue lock was poisoned".to_string())?;
        loop {
            if let Some(index) = queue.iter().position(|value| json_rpc_id_u64(value) == Some(id)) {
                return Ok(queue.remove(index).expect("matched response is present"));
            }
            if self.eof.load(Ordering::SeqCst) {
                return Err(format!("the {} session ended before it answered", self.spec.id));
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(format!(
                    "the {} session did not answer within {} ms",
                    self.spec.id,
                    timeout.as_millis()
                ));
            }
            let (next, _) = self
                .ready
                .wait_timeout(queue, deadline - now)
                .map_err(|_| "the session queue lock was poisoned".to_string())?;
            queue = next;
        }
    }

    fn stop_process(&mut self) {
        self.stopping = true;
        if let Ok(mut w) = self.writer.lock() {
            *w = None;
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(mut killer) = self.killer.take() {
            killer();
        }
    }

    fn join_readers(&mut self) {
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        if let Some(stderr_reader) = self.stderr_reader.take() {
            let _ = stderr_reader.join();
        }
    }

    fn fail_start(&mut self, reason: String) -> Result<(), String> {
        self.stop_process();
        self.join_readers();
        if let Ok(mut handle) = self.resume.lock() {
            *handle = None;
        }
        Err(reason)
    }

    fn apply_config_option(&mut self, session_id: &str, config_id: &str, value: &str) -> Result<Value, String> {
        let id = self.alloc_id();
        let line = format_set_config_option_line(
            id,
            session_id,
            config_id,
            value,
            self.spec.models.wrapped_config_value,
        );
        self.write_raw(&line)?;
        let resp = self.wait_response(id)?;
        if resp.get("error").is_some() {
            let code = resp.pointer("/error/code").and_then(Value::as_i64);
            let detail = rpc_error_text(&resp);
            if code == Some(-32601) {
                return Ok(Value::Null);
            }
            return Err(format!(
                "{} acp rejected config option `{config_id}` (`{value}`): {detail}",
                self.spec.id
            ));
        }
        Ok(resp)
    }

    fn apply_controls_to_session(
        &mut self,
        session_id: &str,
        next: &PersistentControls,
        previous: Option<&PersistentControls>,
    ) -> Result<(), String> {
        let model = trimmed_control(&next.model);
        let prev_model = previous.and_then(|p| trimmed_control(&p.model));
        if let Some(model_val) = model {
            if previous.is_none() || prev_model != Some(model_val) {
                let resp = self.apply_config_option(
                    session_id,
                    self.spec.models.config_option_id,
                    model_val,
                )?;
                if let Some((next_models, next_thoughts)) = extract_config_options_snapshot(&resp) {
                    if !next_models.is_empty() {
                        self.available_models = next_models;
                    }
                    self.available_thought_levels = Some(next_thoughts);
                }
            }
        }

        if let Some(effort_cfg) = self.spec.models.effort_config_option_id {
            let effort = trimmed_control(&next.effort);
            let prev_effort = previous.and_then(|p| trimmed_control(&p.effort));
            if let Some(effort_val) = effort {
                if previous.is_none() || prev_effort != Some(effort_val) {
                    let _ = self.apply_config_option(session_id, effort_cfg, effort_val)?;
                }
            }
        }

        if self.spec.supports_session_mode && self.spec.permission_mode_flag.is_none() {
            let mode = next
                .permission_mode
                .as_deref()
                .and_then(|raw| self.spec.permission_modes.resolve_strict(raw));
            let prev_mode = previous
                .and_then(|p| p.permission_mode.as_deref())
                .and_then(|raw| self.spec.permission_modes.resolve_strict(raw));
            if let Some(mode_val) = mode {
                if previous.is_none() || prev_mode != Some(mode_val) {
                    if let Some(mode_cfg) = self.spec.models.mode_config_option_id {
                        let resp = self.apply_config_option(session_id, mode_cfg, mode_val)?;
                        if resp.is_null() {
                            let mode_id = self.alloc_id();
                            let _ = self.write_raw(&format_set_mode_line(mode_id, session_id, mode_val));
                            let _ = self.wait_response(mode_id);
                        }
                    } else {
                        let mode_id = self.alloc_id();
                        self.write_raw(&format_set_mode_line(mode_id, session_id, mode_val))?;
                        let _ = self.wait_response(mode_id)?;
                    }
                }
            }
        }

        Ok(())
    }

    fn open_session(&mut self, spec: &TransportSpec) -> Result<(), String> {
        let cwd = spec
            .working_directory
            .as_deref()
            .map(str::trim)
            .filter(|cwd| !cwd.is_empty())
            .unwrap_or(".");

        let init_id = self.alloc_id();
        self.write_raw(&format_initialize_line(init_id, self.spec.dialect))?;
        let initialized = self.wait_response(init_id)?;
        if initialized.get("error").is_some() {
            return Err(format!(
                "the {} session refused initialize: {}",
                self.spec.id,
                rpc_error_text(&initialized)
            ));
        }

        let open_id = self.alloc_id();
        let requested_resume = spec
            .resume_handle
            .as_deref()
            .map(str::trim)
            .filter(|handle| !handle.is_empty());

        let open_line = if let Some(handle) = requested_resume {
            format_session_load_line(open_id, handle, cwd)
        } else {
            format_session_new_line(open_id, cwd)
        };
        self.write_raw(&open_line)?;
        let open_timeout = if requested_resume.is_some() {
            ACP_SESSION_LOAD_TIMEOUT
        } else {
            ACP_HANDSHAKE_TIMEOUT
        };
        let opened = self.wait_response_with_timeout(open_id, open_timeout)?;
        if opened.get("error").is_some() {
            return Err(format!(
                "the {} session refused to open: {}",
                self.spec.id,
                rpc_error_text(&opened)
            ));
        }

        let session_id = session_id_of(&opened)
            .or_else(|| requested_resume.map(str::to_string))
            .ok_or_else(|| format!("the {} session did not return a session id", self.spec.id))?;

        if let Some((models, thoughts)) = extract_config_options_snapshot(&opened) {
            self.available_models = models;
            self.available_thought_levels = Some(thoughts);
        }

        if let Ok(mut handle) = self.resume.lock() {
            *handle = Some(session_id.clone());
        }

        let initial_controls = self.controls.clone();
        if let Err(err) = self.apply_controls_to_session(&session_id, &initial_controls, None) {
            if requested_resume.is_some() && !self.eof.load(Ordering::SeqCst) {
                crate::logger::log_session_diag(&format!(
                    "acp_post_load_controls_failed provider={} session_id={} reason={}",
                    self.spec.id, session_id, err
                ));
                if let Ok(mut queue) = self.events.lock() {
                    queue.push_back(TransportEvent::Notice(bounded_notice(&format!(
                        "Resumed {} session, but applying updated controls failed ({err}); continuing with current session controls.",
                        self.spec.id
                    ))));
                }
            } else {
                return Err(err);
            }
        }
        self.applied_controls = initial_controls;

        Ok(())
    }
}

impl fmt::Debug for GenericAcpSession {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("GenericAcpSession")
            .field("provider", &self.spec.id)
            .field("controls", &self.controls)
            .field("program", &self.program)
            .field("spawns", &self.spawns)
            .finish()
    }
}

impl SessionTransport for GenericAcpSession {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if !spec.driver.eq_ignore_ascii_case(self.spec.id) {
            return Err(format!(
                "{} does not match ACP spec `{}`",
                spec.driver, self.spec.id
            ));
        }
        if let Some(reader) = self.reader.take() {
            if reader.is_finished() {
                // Process finished; clean up below.
            } else if self.stopping {
                let _ = reader.join();
            } else {
                self.reader = Some(reader);
                return Err(format!("the {} session already has a running process", self.spec.id));
            }
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
        if let Some(stderr_reader) = self.stderr_reader.take() {
            let _ = stderr_reader.join();
        }
        if let Ok(mut w) = self.writer.lock() {
            *w = None;
        }

        let program = match self.program.clone() {
            Some(path) => path,
            None => resolve_acp_program(self.spec)?,
        };
        let args = self
            .spec
            .build_args(self.controls.permission_mode.as_deref());
        let env = launch_env_with_strip_overrides(self.spec, &spec.extra_env);
        let cwd = spec.working_directory.as_deref().map(Path::new);
        let mut spawned = self.spawner.spawn_with_strips(
            &program,
            &args,
            cwd,
            &env,
            self.spec.env_to_strip,
        )?;

        if let Ok(mut w) = self.writer.lock() {
            *w = Some(spawned.stdin);
        }
        self.child = spawned.child;
        self.killer = spawned.killer;

        if let Ok(mut q) = self.events.lock() {
            q.clear();
        }
        if let Ok(mut r) = self.responses.lock() {
            r.clear();
        }
        if let Ok(mut p) = self.in_flight_prompt_id.lock() {
            *p = None;
        }
        if let Ok(mut rev) = self.pending_reverse_ids.lock() {
            rev.clear();
        }
        if let Ok(mut cmds) = self.pending_available_commands.lock() {
            *cmds = None;
        }
        if let Ok(mut tail) = self.stderr_tail.lock() {
            tail.clear();
        }
        self.eof.store(false, Ordering::SeqCst);
        self.stopping = false;
        self.exit_emitted = false;
        self.next_id = 1;

        let writer = Arc::clone(&self.writer);
        let events = Arc::clone(&self.events);
        let responses = Arc::clone(&self.responses);
        let ready = Arc::clone(&self.ready);
        let resume = Arc::clone(&self.resume);
        let prompt_id = Arc::clone(&self.in_flight_prompt_id);
        let pending_reverse_ids = Arc::clone(&self.pending_reverse_ids);
        let pending_available_commands = Arc::clone(&self.pending_available_commands);
        let eof = Arc::clone(&self.eof);
        let dialect = self.spec.dialect;
        let label = self.spec.id;
        let stdout = spawned.stdout;
        self.reader = Some(std::thread::spawn(move || {
            read_acp_stdout(
                stdout,
                writer,
                events,
                responses,
                ready,
                resume,
                prompt_id,
                pending_reverse_ids,
                pending_available_commands,
                eof,
                dialect,
                label,
            )
        }));

        if let Some(mut stderr) = spawned.stderr.take() {
            let tail = Arc::clone(&self.stderr_tail);
            self.stderr_reader = Some(std::thread::spawn(move || read_tail(&mut stderr, tail)));
        }

        if let Err(reason) = self.open_session(spec) {
            return self.fail_start(reason);
        }
        self.spawns += 1;
        Ok(())
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        if self.stopping {
            return Err(format!("the {} session is already stopped", self.spec.id));
        }
        if self.eof.load(Ordering::SeqCst) {
            return Err(format!(
                "the {} session ended before the message was written",
                self.spec.id
            ));
        }
        let session_id = self.provider_session_id().ok_or_else(|| {
            format!(
                "the {} session has no id, so the message was not written",
                self.spec.id
            )
        })?;

        if self.applied_controls != self.controls {
            let next = self.controls.clone();
            let prev = self.applied_controls.clone();
            self.apply_controls_to_session(&session_id, &next, Some(&prev))?;
            self.applied_controls = next;
        }

        let prompt_id = self.alloc_id();
        if let Ok(mut queue) = self.events.lock() {
            queue.retain(|ev| {
                matches!(ev, TransportEvent::Exit { .. } | TransportEvent::Notice(_))
            });
        }
        if let Ok(mut id) = self.in_flight_prompt_id.lock() {
            *id = Some(prompt_id);
        }

        let line = format_prompt_line(prompt_id, &session_id, prompt);
        if let Err(err) = self.write_raw(&line) {
            if let Ok(mut id) = self.in_flight_prompt_id.lock() {
                if *id == Some(prompt_id) {
                    *id = None;
                }
            }
            return Err(err);
        }
        Ok(())
    }

    fn write_frame(&mut self, frame: &str) -> Result<(), String> {
        let normalized = if let Ok(mut pending) = self.pending_reverse_ids.lock() {
            normalize_reply_frame_id(frame, &mut pending)
        } else {
            frame.trim_end().to_string()
        };
        self.write_raw(&normalized)
    }

    fn interrupt(&mut self) -> Result<(), String> {
        if self.stopping {
            return Ok(());
        }
        let has_in_flight = self
            .in_flight_prompt_id
            .lock()
            .ok()
            .is_some_and(|id| id.is_some());
        if has_in_flight {
            if let Some(sid) = self.provider_session_id() {
                let _ = self.write_raw(&format_cancel_line(&sid));
            }
        }
        self.stop_process();
        self.join_readers();
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        if self.stopping {
            return Ok(());
        }
        if !self.eof.load(Ordering::SeqCst) {
            if let Some(sid) = self.provider_session_id() {
                let close_id = self.alloc_id();
                let _ = self.write_raw(&format_close_line(close_id, &sid));
            }
        }
        self.stop_process();
        self.join_readers();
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
        let reader_finished = self.reader.as_ref().is_some_and(JoinHandle::is_finished);
        if reader_finished && !self.stopping && self.eof.load(Ordering::SeqCst) && !self.exit_emitted {
            self.exit_emitted = true;
            self.join_readers();
            let code = self.child.take().and_then(|mut c| c.wait().ok());
            let tail = self
                .stderr_tail
                .lock()
                .map(|s| s.clone())
                .unwrap_or_default();
            let error = match code {
                Some(0) => None,
                Some(other) => Some(format!(
                    "{} exited with code {other}{}",
                    self.spec.id,
                    tail_detail(&tail)
                )),
                None => {
                    let detail = tail_detail(&tail);
                    if detail.is_empty() {
                        None
                    } else {
                        Some(format!("{} exited unexpectedly{detail}", self.spec.id))
                    }
                }
            };
            events.push(TransportEvent::Exit { code, error });
            if let Ok(mut w) = self.writer.lock() {
                *w = None;
            }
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
        let has_writer = self.writer.lock().ok().is_some_and(|w| w.is_some());
        has_writer && !self.reader.as_ref().is_some_and(JoinHandle::is_finished)
    }

    fn controls(&self) -> Option<PersistentControls> {
        Some(self.controls.clone())
    }

    fn update_controls(&mut self, next: &PersistentControls) -> bool {
        if self.spawns == 0 {
            self.controls = next.clone();
            self.applied_controls = next.clone();
            return true;
        }
        if self.spec.permission_mode_flag.is_some()
            && self.controls.permission_mode != next.permission_mode
        {
            return false;
        }
        self.controls = next.clone();
        true
    }
}

impl Drop for GenericAcpSession {
    fn drop(&mut self) {
        self.stop_process();
        self.join_readers();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acp_session_info_update_emits_title_updated_only_when_non_empty() {
        let empty_line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update"}}}"#;
        let parsed_empty = parse_acp_line(empty_line, None, AcpDialectId::Base, "acp");
        assert!(parsed_empty.events.is_empty());

        let blank_line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update","title":"   "}}}"#;
        let parsed_blank = parse_acp_line(blank_line, None, AcpDialectId::Base, "acp");
        assert!(parsed_blank.events.is_empty());

        let title_line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update","title":"  Fix OAuth Login  "}}}"#;
        let parsed_title = parse_acp_line(title_line, None, AcpDialectId::Base, "acp");
        assert_eq!(parsed_title.conversation_id.as_deref(), Some("s-1"));
        assert_eq!(
            parsed_title.events,
            vec![TransportEvent::TitleUpdated("Fix OAuth Login".to_string())]
        );

        let info_title_line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update","info":{"title":"Nested ACP Title"}}}}"#;
        let parsed_info = parse_acp_line(info_title_line, None, AcpDialectId::Base, "acp");
        assert_eq!(
            parsed_info.events,
            vec![TransportEvent::TitleUpdated("Nested ACP Title".to_string())]
        );

        let name_line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"session_info_update","name":"Fallback Name"}}}"#;
        let parsed_name = parse_acp_line(name_line, None, AcpDialectId::Base, "acp");
        assert_eq!(
            parsed_name.events,
            vec![TransportEvent::TitleUpdated("Fallback Name".to_string())]
        );
    }

    #[test]
    fn acp_available_commands_update_emits_normalized_slash_commands_when_non_empty() {
        let empty_line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"available_commands_update"}}}"#;
        assert!(parse_acp_line(empty_line, None, AcpDialectId::Base, "acp")
            .events
            .is_empty());

        let empty_arr_line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"available_commands_update","availableCommands":[]}}}"#;
        assert!(parse_acp_line(empty_arr_line, None, AcpDialectId::Base, "acp")
            .events
            .is_empty());

        let populated = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"  compact ","description":" Summarize context ","input":{"hint":"<topic>"}},{"name":"/review","inputHint":"PR #"},{"name":" / "},{"name":"compact"}]}}}"#;
        let parsed = parse_acp_line(populated, None, AcpDialectId::Base, "acp");
        assert_eq!(
            parsed.events,
            vec![TransportEvent::AvailableCommands(vec![
                SlashCommandInfo {
                    name: "/compact".to_string(),
                    description: Some("Summarize context".to_string()),
                    input_hint: Some("<topic>".to_string()),
                },
                SlashCommandInfo {
                    name: "/review".to_string(),
                    description: None,
                    input_hint: Some("PR #".to_string()),
                },
            ])]
        );

        let commands_alias = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"commands_update","commands":[{"name":"help","description":"Show help","hint":"topic"}]}}}"#;
        let parsed_alias = parse_acp_line(commands_alias, None, AcpDialectId::Base, "acp");
        assert_eq!(
            parsed_alias.events,
            vec![TransportEvent::AvailableCommands(vec![SlashCommandInfo {
                name: "/help".to_string(),
                description: Some("Show help".to_string()),
                input_hint: Some("topic".to_string()),
            }])]
        );
    }
}
