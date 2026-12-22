//! Persistent Pi RPC transport implementing [`SessionTransport`] over `pi --mode rpc`.
//!
//! Layers cleanly on [`super::jsonl_rpc`] for framing, request-id correlation,
//! bounded line sizes, and stderr tail capture while handling Pi's JSONL
//! protocol: `get_state`, `get_available_models`, `get_commands`, `set_model`,
//! `set_thinking_level`, `abort`, `compact`, `prompt` (`steer` / `followUp`
//! without synthetic client request timeouts), streaming message/tool events,
//! auto-compaction/auto-retry notices, and `extension_ui_request` dialogs.

use std::collections::HashMap;
use std::fmt;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::{json, Value};

use crate::chat::drivers::{declaration, DriverProbe, SystemDriverProbe};
use crate::chat::runtime::bounded_notice;
use crate::chat::session::{SessionTransport, TransportEvent, TransportSpec};
use crate::chat::utils::{resolve_bin, user_home_dir};

use super::controls::{frame_schema, verify_driver_version, PersistentControls};
use super::jsonl_rpc::{
    default_line_notice, send_json_line, spawn_jsonl_rpc, IncomingLine, JsonlRpcChild,
    JsonlRpcConfig,
};

#[cfg(test)]
use super::jsonl_rpc::spawn_jsonl_rpc_from_pipes;
#[cfg(test)]
use std::io::Read;

/// Canonical driver id for the Pi RPC provider.
pub const PI_DRIVER: &str = "pi";

/// Handshake timeout for `get_state` during spawn.
pub const PI_RPC_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Control RPC timeout for `set_model`, `set_thinking_level`, `get_commands`, etc.
pub const PI_RPC_CONTROL_TIMEOUT: Duration = Duration::from_secs(10);

/// How a prompt sent while the Pi agent is already streaming should behave.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PiStreamingBehavior {
    #[default]
    Steer,
    FollowUp,
}

impl PiStreamingBehavior {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Steer => "steer",
            Self::FollowUp => "followUp",
        }
    }
}

/// Auth/provider readiness derived from Pi's `get_state` response.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PiAuthState {
    Configured,
    Unconfigured,
}

/// Model descriptor returned by Pi `get_state` or `get_available_models`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PiModelInfo {
    pub provider: String,
    pub id: String,
    pub name: Option<String>,
}

impl PiModelInfo {
    pub fn qualified_id(&self) -> String {
        let provider = self.provider.trim();
        let id = self.id.trim();
        if provider.is_empty() || id.contains('/') {
            id.to_string()
        } else {
            format!("{provider}/{id}")
        }
    }

    pub fn is_unconfigured_provider(&self) -> bool {
        let p = self.provider.trim();
        p.is_empty() || p.eq_ignore_ascii_case("unknown")
    }
}

/// Slash command descriptor returned by Pi `get_commands`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PiCommandInfo {
    pub name: String,
    pub description: Option<String>,
    pub source: Option<String>,
}

/// Snapshot of Pi session state parsed from `get_state`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PiRpcState {
    pub session_file: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<PiModelInfo>,
    pub thinking_level: Option<String>,
    pub is_streaming: bool,
    pub pending_message_count: u64,
    pub provider_unconfigured: bool,
}

impl PiRpcState {
    /// Returns the durable Pi session handle (preferring `sessionFile`, then `sessionId`).
    pub fn resume_handle(&self) -> Option<String> {
        self.session_file
            .as_deref()
            .or(self.session_id.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    }

    pub fn auth_state(&self) -> PiAuthState {
        if self.provider_unconfigured {
            PiAuthState::Unconfigured
        } else {
            PiAuthState::Configured
        }
    }
}

/// Lifecycle signals emitted by [`parse_pi_rpc_line`] for stateful stream tracking.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PiTurnSignal {
    AgentStart,
    MessageStart,
    AgentEnd,
    TurnFailed,
}

/// Metadata for an interactive `extension_ui_request` dialog awaiting client reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PiExtensionUiPrompt {
    pub id: String,
    pub method: String,
}

/// Normalized result of parsing one stdout line from `pi --mode rpc`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PiParsedLine {
    pub events: Vec<TransportEvent>,
    pub signal: Option<PiTurnSignal>,
    pub saw_text_delta: bool,
    pub saw_thinking_delta: bool,
    pub text_end_fallback: Option<String>,
    pub thinking_end_fallback: Option<String>,
    pub extension_ui_prompt: Option<PiExtensionUiPrompt>,
}

/// Resolves the `pi` binary path across PATH and common user install locations.
pub fn resolve_pi_program() -> Result<PathBuf, String> {
    let mut fallbacks: Vec<String> = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        let npm_dir = PathBuf::from(appdata).join("npm");
        fallbacks.push(npm_dir.join("pi.cmd").to_string_lossy().into_owned());
        fallbacks.push(npm_dir.join("pi.exe").to_string_lossy().into_owned());
    }
    let home = user_home_dir();
    fallbacks.push(home.join(".pi").join("bin").join("pi").to_string_lossy().into_owned());
    fallbacks.push(home.join(".local").join("bin").join("pi").to_string_lossy().into_owned());

    let fallback_refs: Vec<&str> = fallbacks.iter().map(String::as_str).collect();
    resolve_bin(PI_DRIVER, &fallback_refs).ok_or_else(|| {
        "Pi CLI (pi) is not installed; a lasting session cannot start without it".to_string()
    })
}

/// Builds argv for `pi --mode rpc`.
pub fn pi_rpc_args(
    controls: &PersistentControls,
    resume_handle: Option<&str>,
    no_session: bool,
) -> Vec<String> {
    let mut args = vec!["--mode".to_string(), "rpc".to_string()];
    if let Some(handle) = resume_handle.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--session".to_string());
        args.push(handle.to_string());
    } else if no_session {
        args.push("--no-session".to_string());
    }
    if let Some(model) = controls
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        args.push("--model".to_string());
        args.push(model.to_string());
    }
    args
}

/// Splits `"provider/model-id"` on the first `'/'`, falling back to `fallback_provider`
/// (ignoring empty or `"unknown"` providers).
pub fn split_pi_model_spec(raw: &str, fallback_provider: Option<&str>) -> (Option<String>, String) {
    let trimmed = raw.trim();
    if let Some((provider, model_id)) = trimmed.split_once('/') {
        let prov = provider.trim();
        let id = model_id.trim();
        if !prov.is_empty() && !id.is_empty() {
            return (Some(prov.to_string()), id.to_string());
        }
    }
    let clean_fallback = fallback_provider
        .map(str::trim)
        .filter(|p| !p.is_empty() && !p.eq_ignore_ascii_case("unknown"))
        .map(str::to_string);
    (clean_fallback, trimmed.to_string())
}

/// Maps Kite effort tokens onto Pi RPC thinking levels.
pub fn normalize_pi_thinking_level(effort: &str) -> Option<&'static str> {
    match effort.trim().to_ascii_lowercase().as_str() {
        "off" | "none" | "0" => Some("off"),
        "minimal" | "min" => Some("minimal"),
        "low" => Some("low"),
        "medium" | "med" | "default" | "normal" => Some("medium"),
        "high" => Some("high"),
        "xhigh" | "x-high" | "extra-high" | "extra_high" | "extra high" | "overthinking" | "overthink" | "max" | "maximum" | "ultra" | "very_high" | "very-high" | "very high" => Some("xhigh"),
        _ => None,
    }
}

fn with_optional_id(mut payload: Value, id: Option<&str>) -> Value {
    if let Some(clean_id) = id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("id".to_string(), json!(clean_id));
        }
    }
    payload
}

pub fn pi_get_state_request(id: Option<&str>) -> Value {
    with_optional_id(json!({ "type": "get_state" }), id)
}

pub fn pi_get_available_models_request(id: Option<&str>) -> Value {
    with_optional_id(json!({ "type": "get_available_models" }), id)
}

pub fn pi_get_commands_request(id: Option<&str>) -> Value {
    with_optional_id(json!({ "type": "get_commands" }), id)
}

pub fn pi_set_model_request(id: Option<&str>, provider: Option<&str>, model_id: &str) -> Value {
    let mut payload = json!({
        "type": "set_model",
        "modelId": model_id.trim(),
    });
    if let Some(clean_provider) = provider
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown"))
    {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("provider".to_string(), json!(clean_provider));
        }
    }
    with_optional_id(payload, id)
}

pub fn pi_set_thinking_level_request(id: Option<&str>, level: &str) -> Value {
    with_optional_id(
        json!({
            "type": "set_thinking_level",
            "level": level.trim(),
        }),
        id,
    )
}

pub fn pi_abort_request(id: Option<&str>) -> Value {
    with_optional_id(json!({ "type": "abort" }), id)
}

pub fn pi_compact_request(id: Option<&str>, custom_instructions: Option<&str>) -> Value {
    let mut payload = json!({ "type": "compact" });
    if let Some(instr) = custom_instructions
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("customInstructions".to_string(), json!(instr));
        }
    }
    with_optional_id(payload, id)
}

/// Builds a Pi `prompt` envelope. Intentionally NEVER includes an `"id"` field
/// because Pi may run an entire multi-turn agent loop without pairing `prompt`
/// completion to a synchronous client request timeout.
pub fn pi_prompt_request(prompt: &str, streaming_behavior: Option<PiStreamingBehavior>) -> Value {
    let mut payload = json!({
        "type": "prompt",
        "message": prompt,
        "images": [],
    });
    if let Some(behavior) = streaming_behavior {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("streamingBehavior".to_string(), json!(behavior.as_str()));
        }
    }
    payload
}

pub fn pi_extension_ui_cancel_response(id: &str) -> Value {
    json!({
        "type": "extension_ui_response",
        "id": id,
        "cancelled": true,
    })
}

pub fn pi_extension_ui_confirm_response(id: &str, confirmed: bool) -> Value {
    json!({
        "type": "extension_ui_response",
        "id": id,
        "confirmed": confirmed,
    })
}

pub fn pi_extension_ui_value_response(id: &str, value: &str) -> Value {
    json!({
        "type": "extension_ui_response",
        "id": id,
        "value": value,
    })
}

fn non_empty_str(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn parse_pi_model_value(value: &Value) -> Option<PiModelInfo> {
    if let Some(obj) = value.as_object() {
        let id = non_empty_str(obj.get("id").or_else(|| obj.get("modelId")))?;
        let provider = non_empty_str(obj.get("provider")).unwrap_or_default();
        let name = non_empty_str(obj.get("name"));
        return Some(PiModelInfo { provider, id, name });
    }
    if let Some(raw) = value.as_str().map(str::trim).filter(|s| !s.is_empty()) {
        let (provider, id) = split_pi_model_spec(raw, None);
        return Some(PiModelInfo {
            provider: provider.unwrap_or_default(),
            id,
            name: None,
        });
    }
    None
}

fn unwrap_pi_response_data(response: &Value) -> Result<&Value, String> {
    if response.get("success").and_then(Value::as_bool) == Some(false) {
        let cmd = non_empty_str(response.get("command")).unwrap_or_else(|| "rpc".to_string());
        let err = non_empty_str(response.get("error"))
            .unwrap_or_else(|| "no detail was reported".to_string());
        return Err(format!("pi {cmd} failed: {err}"));
    }
    Ok(response.get("data").unwrap_or(response))
}

/// Parses a `get_state` response payload into [`PiRpcState`] and detects an
/// unconfigured `"unknown"` provider state.
pub fn parse_pi_get_state_response(response: &Value) -> Result<PiRpcState, String> {
    let data = unwrap_pi_response_data(response)?;
    let session_file = non_empty_str(data.get("sessionFile").or_else(|| data.get("session_file")));
    let session_id = non_empty_str(data.get("sessionId").or_else(|| data.get("session_id")));
    let model = data.get("model").and_then(parse_pi_model_value);
    let thinking_level =
        non_empty_str(data.get("thinkingLevel").or_else(|| data.get("thinking_level")));
    let is_streaming = data
        .get("isStreaming")
        .or_else(|| data.get("is_streaming"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let pending_message_count = data
        .get("pendingMessageCount")
        .or_else(|| data.get("pending_message_count"))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    let raw_provider_unknown = non_empty_str(data.get("provider"))
        .is_some_and(|p| p.eq_ignore_ascii_case("unknown"));
    let provider_unconfigured = raw_provider_unknown
        || model
            .as_ref()
            .is_none_or(PiModelInfo::is_unconfigured_provider);

    Ok(PiRpcState {
        session_file,
        session_id,
        model,
        thinking_level,
        is_streaming,
        pending_message_count,
        provider_unconfigured,
    })
}

/// Parses `get_available_models` response data into model descriptors.
pub fn parse_pi_available_models_response(response: &Value) -> Result<Vec<PiModelInfo>, String> {
    let data = unwrap_pi_response_data(response)?;
    let list = data
        .get("models")
        .and_then(Value::as_array)
        .or_else(|| data.as_array())
        .ok_or_else(|| "pi get_available_models response missing models array".to_string())?;
    Ok(list.iter().filter_map(parse_pi_model_value).collect())
}

/// Parses `get_commands` response data into command descriptors.
pub fn parse_pi_commands_response(response: &Value) -> Result<Vec<PiCommandInfo>, String> {
    let data = unwrap_pi_response_data(response)?;
    let list = data
        .get("commands")
        .and_then(Value::as_array)
        .or_else(|| data.as_array())
        .ok_or_else(|| "pi get_commands response missing commands array".to_string())?;
    Ok(list
        .iter()
        .filter_map(|item| {
            let name = non_empty_str(item.get("name"))?;
            Some(PiCommandInfo {
                name,
                description: non_empty_str(item.get("description")),
                source: non_empty_str(item.get("source")),
            })
        })
        .collect())
}

fn extract_pi_tool_output(val: Option<&Value>) -> String {
    let Some(val) = val else {
        return String::new();
    };
    if val.is_null() {
        return String::new();
    }
    if let Some(s) = val.as_str() {
        return s.to_string();
    }
    if let Some(parts) = val.get("content").and_then(Value::as_array) {
        let mut chunks = Vec::new();
        for part in parts {
            if let Some(text) = part.get("text").and_then(Value::as_str) {
                if !text.is_empty() {
                    chunks.push(text.to_string());
                }
            }
        }
        if !chunks.is_empty() {
            return chunks.join("\n");
        }
    }
    if let Some(details_out) = val
        .pointer("/details/stdout")
        .or_else(|| val.pointer("/details/output"))
        .and_then(Value::as_str)
    {
        return details_out.to_string();
    }
    serde_json::to_string(val).unwrap_or_default()
}

fn error_message_from(value: &Value) -> String {
    non_empty_str(value.get("errorMessage"))
        .or_else(|| non_empty_str(value.get("error")))
        .or_else(|| non_empty_str(value.pointer("/error/message")))
        .or_else(|| non_empty_str(value.get("message")))
        .unwrap_or_else(|| "no detail was reported".to_string())
}

/// Parses one stdout line from `pi --mode rpc` into [`PiParsedLine`].
pub fn parse_pi_rpc_line(line: &str) -> PiParsedLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return PiParsedLine::default();
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return PiParsedLine {
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "pi wrote a non-JSON line (schema=non-json): {trimmed}"
            )))],
            ..Default::default()
        };
    };
    parse_pi_rpc_value(trimmed, &value)
}

/// Parses an already-decoded JSON value from `pi --mode rpc` into [`PiParsedLine`].
pub fn parse_pi_rpc_value(_raw: &str, value: &Value) -> PiParsedLine {
    let Some(kind) = value.get("type").and_then(Value::as_str) else {
        return PiParsedLine {
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "pi sent an unknown frame (schema={})",
                frame_schema(value)
            )))],
            ..Default::default()
        };
    };

    match kind {
        "agent_start" => PiParsedLine {
            signal: Some(PiTurnSignal::AgentStart),
            ..Default::default()
        },
        "message_start" => PiParsedLine {
            signal: Some(PiTurnSignal::MessageStart),
            ..Default::default()
        },
        "turn_start" | "turn_end" => PiParsedLine::default(),
        "message_update" => parse_pi_message_update(value),
        "message_end" => parse_pi_message_end(value),
        "tool_execution_start" => parse_pi_tool_start(value),
        "tool_execution_update" => parse_pi_tool_update(value),
        "tool_execution_end" => parse_pi_tool_end(value),
        "agent_end" => {
            let err = non_empty_str(value.get("errorMessage"))
                .or_else(|| non_empty_str(value.get("error")))
                .or_else(|| non_empty_str(value.pointer("/error/message")));
            let events = if let Some(detail) = err {
                vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                    "pi agent error: {detail}"
                )))]
            } else {
                vec![TransportEvent::TurnEnded]
            };
            PiParsedLine {
                events,
                signal: Some(PiTurnSignal::AgentEnd),
                ..Default::default()
            }
        }
        "auto_compaction_start" => {
            let reason = non_empty_str(value.get("reason"))
                .map(|r| format!(" ({r})"))
                .unwrap_or_default();
            PiParsedLine {
                events: vec![TransportEvent::Notice(bounded_notice(&format!(
                    "pi started auto-compaction{reason}"
                )))],
                ..Default::default()
            }
        }
        "auto_compaction_end" => {
            let aborted = value.get("aborted").and_then(Value::as_bool).unwrap_or(false);
            let msg = if let Some(err) = non_empty_str(value.get("errorMessage")) {
                format!("pi auto-compaction failed: {err}")
            } else if aborted {
                "pi auto-compaction was aborted".to_string()
            } else if let Some(tokens) = value
                .pointer("/result/tokensBefore")
                .and_then(Value::as_u64)
            {
                format!("pi auto-compaction finished (tokens before: {tokens})")
            } else {
                "pi auto-compaction finished".to_string()
            };
            PiParsedLine {
                events: vec![TransportEvent::Notice(bounded_notice(&msg))],
                ..Default::default()
            }
        }
        "auto_retry_start" => {
            let attempt = value.get("attempt").and_then(Value::as_u64).unwrap_or(1);
            let max_attempts = value
                .get("maxAttempts")
                .and_then(Value::as_u64)
                .unwrap_or(attempt);
            let delay_ms = value.get("delayMs").and_then(Value::as_u64);
            let err = non_empty_str(value.get("errorMessage"));
            let mut msg = format!("pi retrying turn ({attempt}/{max_attempts})");
            if let Some(ms) = delay_ms {
                msg.push_str(&format!(" in {ms} ms"));
            }
            if let Some(detail) = err {
                msg.push_str(&format!(": {detail}"));
            }
            PiParsedLine {
                events: vec![TransportEvent::Notice(bounded_notice(&msg))],
                ..Default::default()
            }
        }
        "auto_retry_end" => {
            let success = value.get("success").and_then(Value::as_bool).unwrap_or(false);
            let msg = if success {
                "pi auto-retry succeeded".to_string()
            } else {
                let err = non_empty_str(value.get("finalError"))
                    .unwrap_or_else(|| "retry limit reached".to_string());
                format!("pi auto-retry failed: {err}")
            };
            PiParsedLine {
                events: vec![TransportEvent::Notice(bounded_notice(&msg))],
                ..Default::default()
            }
        }
        "extension_ui_request" => parse_pi_extension_ui_request(value),
        "response" => {
            let success = value.get("success").and_then(Value::as_bool).unwrap_or(true);
            if success {
                return PiParsedLine::default();
            }
            let cmd = non_empty_str(value.get("command")).unwrap_or_else(|| "unknown".to_string());
            let err = error_message_from(value);
            if cmd == "prompt" {
                PiParsedLine {
                    events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                        "pi prompt failed: {err}"
                    )))],
                    signal: Some(PiTurnSignal::TurnFailed),
                    ..Default::default()
                }
            } else {
                PiParsedLine {
                    events: vec![TransportEvent::Notice(bounded_notice(&format!(
                        "pi command `{cmd}` failed: {err}"
                    )))],
                    ..Default::default()
                }
            }
        }
        other => PiParsedLine {
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "pi frame `{other}` is not recognized (schema={})",
                frame_schema(value)
            )))],
            ..Default::default()
        },
    }
}

fn parse_pi_message_update(value: &Value) -> PiParsedLine {
    let evt = value.get("assistantMessageEvent").unwrap_or(value);
    let sub_type = evt.get("type").and_then(Value::as_str).unwrap_or("unknown");
    match sub_type {
        "text_delta" => {
            let delta = evt
                .get("delta")
                .or_else(|| evt.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if delta.is_empty() {
                PiParsedLine::default()
            } else {
                PiParsedLine {
                    events: vec![TransportEvent::Text(delta.to_string())],
                    saw_text_delta: true,
                    ..Default::default()
                }
            }
        }
        "text_end" => {
            let content = evt
                .get("content")
                .or_else(|| evt.get("text"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            PiParsedLine {
                text_end_fallback: content,
                ..Default::default()
            }
        }
        "thinking_delta" => {
            let delta = evt
                .get("delta")
                .or_else(|| evt.get("thinking"))
                .or_else(|| evt.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if delta.is_empty() {
                PiParsedLine::default()
            } else {
                let activity = json!({
                    "type": "thought_delta",
                    "provider": PI_DRIVER,
                    "text": delta,
                })
                .to_string();
                PiParsedLine {
                    events: vec![TransportEvent::Activity(activity)],
                    saw_thinking_delta: true,
                    ..Default::default()
                }
            }
        }
        "thinking_end" => {
            let content = evt
                .get("content")
                .or_else(|| evt.get("thinking"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            PiParsedLine {
                thinking_end_fallback: content,
                ..Default::default()
            }
        }
        "text_start" | "thinking_start" | "toolcall_start" | "toolcall_delta" | "toolcall_end"
        | "start" | "done" => PiParsedLine::default(),
        "error" => {
            let reason = non_empty_str(evt.get("reason"))
                .or_else(|| non_empty_str(evt.pointer("/error/errorMessage")))
                .or_else(|| non_empty_str(evt.get("errorMessage")))
                .or_else(|| non_empty_str(evt.get("error")))
                .unwrap_or_else(|| "assistant stream error".to_string());
            PiParsedLine {
                events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                    "pi error: {reason}"
                )))],
                signal: Some(PiTurnSignal::TurnFailed),
                ..Default::default()
            }
        }
        other => PiParsedLine {
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "pi message_update `{other}` is not projected (schema={})",
                frame_schema(evt)
            )))],
            ..Default::default()
        },
    }
}

fn parse_pi_message_end(value: &Value) -> PiParsedLine {
    let msg = value.get("message").unwrap_or(value);
    let stop_reason = msg
        .get("stopReason")
        .or_else(|| value.get("stopReason"))
        .and_then(Value::as_str)
        .unwrap_or("");

    if stop_reason.eq_ignore_ascii_case("error") {
        let detail = non_empty_str(msg.get("errorMessage"))
            .or_else(|| non_empty_str(msg.get("error")))
            .or_else(|| non_empty_str(value.get("errorMessage")))
            .or_else(|| non_empty_str(value.get("error")))
            .unwrap_or_else(|| "unknown error".to_string());
        return PiParsedLine {
            events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                "pi error: {detail}"
            )))],
            signal: Some(PiTurnSignal::TurnFailed),
            ..Default::default()
        };
    }

    if stop_reason.eq_ignore_ascii_case("aborted") {
        return PiParsedLine {
            events: vec![TransportEvent::Notice(bounded_notice(
                "pi turn was aborted",
            ))],
            ..Default::default()
        };
    }

    if let Some(usage) = msg.get("usage").or_else(|| value.get("usage")) {
        let input = usage
            .get("input")
            .or_else(|| usage.get("inputTokens"))
            .or_else(|| usage.get("input_tokens"))
            .and_then(Value::as_i64);
        let output = usage
            .get("output")
            .or_else(|| usage.get("outputTokens"))
            .or_else(|| usage.get("output_tokens"))
            .and_then(Value::as_i64);
        if input.is_some() || output.is_some() {
            let mut normalized = json!({
                "inputTokens": input.unwrap_or(0),
                "outputTokens": output.unwrap_or(0),
            });
            if let Some(cached) = usage
                .get("cacheRead")
                .or_else(|| usage.get("cachedReadTokens"))
                .or_else(|| usage.get("cache_read_input_tokens"))
                .and_then(Value::as_i64)
            {
                normalized["cachedReadTokens"] = json!(cached);
            }
            if let Some(ctx) = usage
                .get("contextWindow")
                .or_else(|| usage.get("contextWindowTokens"))
                .and_then(Value::as_i64)
            {
                normalized["contextWindowTokens"] = json!(ctx);
            }
            let activity = json!({
                "type": "usage_update",
                "provider": PI_DRIVER,
                "usage": normalized,
            })
            .to_string();
            return PiParsedLine {
                events: vec![TransportEvent::Activity(activity)],
                ..Default::default()
            };
        }
    }

    PiParsedLine::default()
}

fn parse_pi_tool_start(value: &Value) -> PiParsedLine {
    let tool_call_id = non_empty_str(value.get("toolCallId")).unwrap_or_else(|| "tool".to_string());
    let tool_name = non_empty_str(value.get("toolName")).unwrap_or_else(|| "tool".to_string());
    let args = value.get("args").cloned().unwrap_or(Value::Null);
    let activity = json!({
        "type": "tool_call",
        "provider": PI_DRIVER,
        "sourceEvent": "tool_execution_start",
        "toolCallId": tool_call_id,
        "toolName": tool_name,
        "name": tool_name,
        "title": tool_name,
        "status": "inProgress",
        "rawInput": args,
    })
    .to_string();
    PiParsedLine {
        events: vec![TransportEvent::Activity(activity)],
        ..Default::default()
    }
}

fn parse_pi_tool_update(value: &Value) -> PiParsedLine {
    let tool_call_id = non_empty_str(value.get("toolCallId")).unwrap_or_else(|| "tool".to_string());
    let tool_name = non_empty_str(value.get("toolName")).unwrap_or_else(|| "tool".to_string());
    let output = extract_pi_tool_output(value.get("partialResult").or_else(|| value.get("result")));
    let mut activity = json!({
        "type": "tool_call_update",
        "provider": PI_DRIVER,
        "sourceEvent": "tool_execution_update",
        "toolCallId": tool_call_id,
        "toolName": tool_name,
        "name": tool_name,
        "status": "inProgress",
        "rawOutput": output,
    });
    if let Some(args) = value.get("args") {
        if !args.is_null() {
            activity["rawInput"] = args.clone();
        }
    }
    PiParsedLine {
        events: vec![TransportEvent::Activity(activity.to_string())],
        ..Default::default()
    }
}

fn parse_pi_tool_end(value: &Value) -> PiParsedLine {
    let tool_call_id = non_empty_str(value.get("toolCallId")).unwrap_or_else(|| "tool".to_string());
    let tool_name = non_empty_str(value.get("toolName")).unwrap_or_else(|| "tool".to_string());
    let is_error = value.get("isError").and_then(Value::as_bool).unwrap_or(false);
    let output = extract_pi_tool_output(value.get("result"));
    let activity = json!({
        "type": "tool_call_update",
        "provider": PI_DRIVER,
        "sourceEvent": "tool_execution_end",
        "toolCallId": tool_call_id,
        "toolName": tool_name,
        "name": tool_name,
        "status": if is_error { "failed" } else { "completed" },
        "isError": is_error,
        "rawOutput": output,
    })
    .to_string();
    PiParsedLine {
        events: vec![TransportEvent::Activity(activity)],
        ..Default::default()
    }
}

fn parse_pi_extension_ui_request(value: &Value) -> PiParsedLine {
    let method = non_empty_str(value.get("method")).unwrap_or_else(|| "unknown".to_string());
    let id = non_empty_str(value.get("id")).unwrap_or_default();
    let title = non_empty_str(value.get("title")).unwrap_or_else(|| "Extension prompt".to_string());
    let message = non_empty_str(value.get("message"))
        .or_else(|| non_empty_str(value.get("placeholder")))
        .or_else(|| non_empty_str(value.get("statusText")))
        .or_else(|| non_empty_str(value.get("text")))
        .unwrap_or_default();

    match method.as_str() {
        "notify" => {
            let level = non_empty_str(value.get("notifyType"))
                .map(|t| format!("[{t}] "))
                .unwrap_or_default();
            let text = if message.is_empty() { title } else { message };
            PiParsedLine {
                events: vec![TransportEvent::Notice(bounded_notice(&format!(
                    "pi extension: {level}{text}"
                )))],
                ..Default::default()
            }
        }
        "setStatus" | "setWidget" | "setTitle" | "set_editor_text" => {
            let text = non_empty_str(value.get("statusText"))
                .or_else(|| non_empty_str(value.get("text")))
                .or_else(|| non_empty_str(value.get("title")));
            let events = match text {
                Some(detail) => vec![TransportEvent::Notice(bounded_notice(&format!(
                    "pi extension ({method}): {detail}"
                )))],
                None => Vec::new(),
            };
            PiParsedLine {
                events,
                ..Default::default()
            }
        }
        "confirm" => {
            let detail_text = if message.is_empty() {
                title.clone()
            } else {
                message.clone()
            };
            let activity = json!({
                "type": "extension_ui_request",
                "provider": PI_DRIVER,
                "method": "session/request_permission",
                "piMethod": "confirm",
                "id": id,
                "title": title,
                "message": message,
                "params": {
                    "id": id,
                    "toolName": "pi_extension",
                    "title": title,
                    "detail": detail_text,
                    "options": [
                        { "optionId": "confirm", "name": "Confirm", "kind": "allow_once" },
                        { "optionId": "cancel", "name": "Cancel", "kind": "reject_once" }
                    ]
                }
            })
            .to_string();
            let extension_ui_prompt = (!id.is_empty()).then(|| PiExtensionUiPrompt { id, method });
            PiParsedLine {
                events: vec![TransportEvent::Activity(activity)],
                extension_ui_prompt,
                ..Default::default()
            }
        }
        _ => {
            let options = value
                .get("options")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let header = if message.is_empty() {
                title.clone()
            } else {
                format!("{title}: {message}")
            };
            let allow_custom = method != "select";
            let activity = json!({
                "type": "extension_ui_request",
                "provider": PI_DRIVER,
                "method": "AskUserQuestion",
                "piMethod": method,
                "id": id,
                "title": title,
                "message": message,
                "options": options,
                "params": {
                    "id": id,
                    "questions": [{
                        "id": "q0",
                        "header": header,
                        "options": options,
                        "allowCustomAnswer": allow_custom,
                        "allowAttachments": false,
                        "multiSelect": false
                    }]
                }
            })
            .to_string();
            let extension_ui_prompt = (!id.is_empty()).then(|| PiExtensionUiPrompt { id, method });
            PiParsedLine {
                events: vec![TransportEvent::Activity(activity)],
                extension_ui_prompt,
                ..Default::default()
            }
        }
    }
}

/// Translates an incoming client reply (`extension_ui_response` directly or a
/// Kite JSON-RPC approval / user-input reply matching `pending_ui_method`) into
/// Pi's `extension_ui_response` JSON payload.
pub fn translate_client_frame_for_pi(frame: &str, pending_ui_method: Option<&str>) -> Option<Value> {
    let value = serde_json::from_str::<Value>(frame.trim()).ok()?;
    if value.get("type").and_then(Value::as_str) == Some("extension_ui_response") {
        return Some(value);
    }
    let method = pending_ui_method?;
    let id = super::jsonl_rpc::value_id_as_string(value.get("id")?)?;
    if value.get("error").is_some() {
        return Some(pi_extension_ui_cancel_response(&id));
    }
    let result = value.get("result")?;
    if method == "confirm" {
        let decision = non_empty_str(
            result
                .pointer("/outcome/optionId")
                .or_else(|| result.get("decision"))
                .or_else(|| result.get("optionId")),
        )
        .unwrap_or_default()
        .to_ascii_lowercase();
        let confirmed = matches!(
            decision.as_str(),
            "confirm"
                | "allow"
                | "allowonce"
                | "allow_once"
                | "allowforsession"
                | "allow_for_session"
                | "alwaysallow"
                | "always_allow"
                | "accept"
        );
        if decision == "cancel" || decision == "cancelled" {
            return Some(pi_extension_ui_cancel_response(&id));
        }
        return Some(pi_extension_ui_confirm_response(&id, confirmed));
    }

    if let Some(answers) = result.get("answers") {
        if let Some(text) = extract_first_answer_text(answers) {
            return Some(pi_extension_ui_value_response(&id, &text));
        }
    }
    if let Some(val) = non_empty_str(result.get("value")) {
        return Some(pi_extension_ui_value_response(&id, &val));
    }
    Some(pi_extension_ui_cancel_response(&id))
}

fn extract_first_answer_text(answers: &Value) -> Option<String> {
    if let Some(s) = answers.as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return Some(s.to_string());
    }
    if let Some(arr) = answers.as_array() {
        return arr.iter().find_map(extract_first_answer_text);
    }
    if let Some(obj) = answers.as_object() {
        if let Some(inner) = obj.get("answers") {
            if let Some(found) = extract_first_answer_text(inner) {
                return Some(found);
            }
        }
        return obj.values().find_map(extract_first_answer_text);
    }
    None
}

#[derive(Default)]
struct PiStreamState {
    is_streaming: AtomicBool,
    turn_failed_in_agent: AtomicBool,
    emitted_text_delta: AtomicBool,
    emitted_thinking_delta: AtomicBool,
    pending_ui_requests: Mutex<HashMap<String, String>>,
    stdin_weak: Mutex<Option<Weak<Mutex<Option<Box<dyn Write + Send>>>>>>,
}

impl PiStreamState {
    fn reset_for_fresh_run(&self) {
        self.turn_failed_in_agent.store(false, Ordering::SeqCst);
        self.emitted_text_delta.store(false, Ordering::SeqCst);
        self.emitted_thinking_delta.store(false, Ordering::SeqCst);
    }

    fn set_stdin_weak(&self, weak: Weak<Mutex<Option<Box<dyn Write + Send>>>>) {
        if let Ok(mut guard) = self.stdin_weak.lock() {
            *guard = Some(weak);
        }
    }

    fn try_send_json(&self, payload: &Value) -> bool {
        let weak_opt = self
            .stdin_weak
            .lock()
            .ok()
            .and_then(|guard| guard.clone());
        let Some(weak) = weak_opt else {
            return false;
        };
        let Some(stdin_arc) = weak.upgrade() else {
            return false;
        };
        let Ok(mut stdin_guard) = stdin_arc.lock() else {
            return false;
        };
        let Some(writer) = stdin_guard.as_mut() else {
            return false;
        };
        send_json_line(writer.as_mut(), payload).is_ok()
    }
}

fn handle_pi_incoming_line(
    line: IncomingLine,
    stream: &PiStreamState,
    auto_cancel_extension_ui: bool,
) -> Vec<TransportEvent> {
    let parsed = match line {
        IncomingLine::Json { raw, value } => parse_pi_rpc_value(&raw, &value),
        IncomingLine::NonJson { .. } | IncomingLine::Oversized { .. } => {
            return vec![default_line_notice(PI_DRIVER, &line)];
        }
    };

    if parsed.saw_text_delta {
        stream.emitted_text_delta.store(true, Ordering::SeqCst);
    }
    if parsed.saw_thinking_delta {
        stream.emitted_thinking_delta.store(true, Ordering::SeqCst);
    }

    let mut out = Vec::new();
    if let Some(ref fallback) = parsed.text_end_fallback {
        if !stream.emitted_text_delta.swap(true, Ordering::SeqCst) {
            out.push(TransportEvent::Text(fallback.clone()));
        }
    }
    if let Some(ref fallback) = parsed.thinking_end_fallback {
        if !stream.emitted_thinking_delta.swap(true, Ordering::SeqCst) {
            let activity = json!({
                "type": "thought_delta",
                "provider": PI_DRIVER,
                "text": fallback,
            })
            .to_string();
            out.push(TransportEvent::Activity(activity));
        }
    }

    if let Some(ui_req) = parsed.extension_ui_prompt {
        if auto_cancel_extension_ui {
            let cancel_payload = pi_extension_ui_cancel_response(&ui_req.id);
            let _ = stream.try_send_json(&cancel_payload);
            out.push(TransportEvent::Notice(bounded_notice(&format!(
                "pi auto-cancelled interactive extension UI `{}` ({})",
                ui_req.method, ui_req.id
            ))));
            return out;
        }
        if let Ok(mut pending) = stream.pending_ui_requests.lock() {
            pending.insert(ui_req.id, ui_req.method);
        }
    }

    match parsed.signal {
        Some(PiTurnSignal::AgentStart) => {
            stream.is_streaming.store(true, Ordering::SeqCst);
            stream.reset_for_fresh_run();
        }
        Some(PiTurnSignal::MessageStart) => {
            stream.emitted_text_delta.store(false, Ordering::SeqCst);
            stream.emitted_thinking_delta.store(false, Ordering::SeqCst);
        }
        Some(PiTurnSignal::TurnFailed) => {
            stream.turn_failed_in_agent.store(true, Ordering::SeqCst);
            if !stream.is_streaming.load(Ordering::SeqCst) {
                stream.is_streaming.store(false, Ordering::SeqCst);
            }
        }
        Some(PiTurnSignal::AgentEnd) => {
            stream.is_streaming.store(false, Ordering::SeqCst);
            stream.emitted_text_delta.store(false, Ordering::SeqCst);
            stream.emitted_thinking_delta.store(false, Ordering::SeqCst);
            let already_failed = stream.turn_failed_in_agent.swap(false, Ordering::SeqCst);
            for ev in parsed.events {
                if already_failed && matches!(ev, TransportEvent::TurnEnded) {
                    continue;
                }
                out.push(ev);
            }
            return out;
        }
        None => {}
    }

    out.extend(parsed.events);
    out
}

/// Persistent Pi RPC session transport (`pi --mode rpc`).
pub struct PiRpcSession {
    controls: PersistentControls,
    program: Option<PathBuf>,
    probe: Option<Box<dyn DriverProbe>>,
    no_session: bool,
    streaming_behavior: PiStreamingBehavior,
    auto_cancel_extension_ui: bool,
    rpc: Option<JsonlRpcChild>,
    state: Arc<Mutex<Option<PiRpcState>>>,
    stream_state: Arc<PiStreamState>,
    spawns: u32,
    stopping: bool,
}

impl PiRpcSession {
    pub fn new(controls: PersistentControls) -> Self {
        Self::with_program(controls, None)
    }

    pub fn with_program(controls: PersistentControls, program: Option<PathBuf>) -> Self {
        Self {
            controls,
            program,
            probe: Some(Box::new(SystemDriverProbe)),
            no_session: false,
            streaming_behavior: PiStreamingBehavior::Steer,
            auto_cancel_extension_ui: false,
            rpc: None,
            state: Arc::new(Mutex::new(None)),
            stream_state: Arc::new(PiStreamState::default()),
            spawns: 0,
            stopping: false,
        }
    }

    pub fn with_probe(
        controls: PersistentControls,
        program: Option<PathBuf>,
        probe: Box<dyn DriverProbe>,
    ) -> Self {
        let mut session = Self::with_program(controls, program);
        session.probe = Some(probe);
        session
    }

    pub fn without_probe(mut self) -> Self {
        self.probe = None;
        self
    }

    pub fn with_no_session(mut self, no_session: bool) -> Self {
        self.no_session = no_session;
        self
    }

    pub fn with_streaming_behavior(mut self, behavior: PiStreamingBehavior) -> Self {
        self.streaming_behavior = behavior;
        self
    }

    pub fn with_auto_cancel_extension_ui(mut self, enabled: bool) -> Self {
        self.auto_cancel_extension_ui = enabled;
        self
    }

    /// Queries current session state from the live `pi --mode rpc` process.
    pub fn get_state(&mut self) -> Result<PiRpcState, String> {
        let resp = self
            .rpc_ref()?
            .request(pi_get_state_request(None), PI_RPC_HANDSHAKE_TIMEOUT)?;
        let parsed = parse_pi_get_state_response(&resp)?;
        self.stream_state
            .is_streaming
            .store(parsed.is_streaming, Ordering::SeqCst);
        if let Ok(mut guard) = self.state.lock() {
            *guard = Some(parsed.clone());
        }
        Ok(parsed)
    }

    /// Queries models available to the running Pi instance.
    pub fn get_available_models(&self) -> Result<Vec<PiModelInfo>, String> {
        let resp = self
            .rpc_ref()?
            .request(pi_get_available_models_request(None), PI_RPC_CONTROL_TIMEOUT)?;
        parse_pi_available_models_response(&resp)
    }

    /// Queries slash commands registered in the running Pi instance.
    pub fn get_commands(&self) -> Result<Vec<PiCommandInfo>, String> {
        let resp = self
            .rpc_ref()?
            .request(pi_get_commands_request(None), PI_RPC_CONTROL_TIMEOUT)?;
        parse_pi_commands_response(&resp)
    }

    /// Switches model on the live Pi process via `set_model`.
    pub fn set_model(&mut self, raw_model: &str) -> Result<(), String> {
        let fallback_provider = self.current_provider();
        let (provider, model_id) = split_pi_model_spec(raw_model, fallback_provider.as_deref());
        if model_id.is_empty() {
            return Err("pi set_model requires a non-empty model id".to_string());
        }
        let resp = self.rpc_ref()?.request(
            pi_set_model_request(None, provider.as_deref(), &model_id),
            PI_RPC_CONTROL_TIMEOUT,
        )?;
        unwrap_pi_response_data(&resp)?;
        if let Ok(mut guard) = self.state.lock() {
            if let Some(ref mut st) = *guard {
                let resolved_provider = provider.unwrap_or_else(|| {
                    st.model
                        .as_ref()
                        .map(|m| m.provider.clone())
                        .unwrap_or_default()
                });
                let unconfigured = resolved_provider.trim().is_empty()
                    || resolved_provider.eq_ignore_ascii_case("unknown");
                st.model = Some(PiModelInfo {
                    provider: resolved_provider,
                    id: model_id,
                    name: None,
                });
                st.provider_unconfigured = unconfigured;
            }
        }
        Ok(())
    }

    /// Switches thinking level on the live Pi process via `set_thinking_level`.
    pub fn set_thinking_level(&mut self, level: &str) -> Result<(), String> {
        let normalized = normalize_pi_thinking_level(level).unwrap_or(level.trim());
        let resp = self.rpc_ref()?.request(
            pi_set_thinking_level_request(None, normalized),
            PI_RPC_CONTROL_TIMEOUT,
        )?;
        unwrap_pi_response_data(&resp)?;
        if let Ok(mut guard) = self.state.lock() {
            if let Some(ref mut st) = *guard {
                st.thinking_level = Some(normalized.to_string());
            }
        }
        Ok(())
    }

    /// Triggers manual context compaction via `compact`.
    pub fn compact(&self, custom_instructions: Option<&str>) -> Result<(), String> {
        let resp = self.rpc_ref()?.request(
            pi_compact_request(None, custom_instructions),
            PI_RPC_CONTROL_TIMEOUT,
        )?;
        unwrap_pi_response_data(&resp).map(|_| ())
    }

    /// Sends an `abort` command to cancel the active turn while keeping the process alive.
    pub fn abort(&self) -> Result<(), String> {
        self.rpc_ref()?.send_json(&pi_abort_request(None))
    }

    /// Sends a prompt with an explicit streaming behavior when Pi is mid-turn.
    pub fn write_turn_with_behavior(
        &mut self,
        prompt: &str,
        behavior: Option<PiStreamingBehavior>,
    ) -> Result<(), String> {
        let rpc = self.rpc_ref()?;
        let currently_streaming = self.stream_state.is_streaming.load(Ordering::SeqCst);
        let effective_behavior = if currently_streaming {
            Some(behavior.unwrap_or(self.streaming_behavior))
        } else {
            None
        };
        let frame = pi_prompt_request(prompt, effective_behavior);
        rpc.send_json(&frame)?;
        if !currently_streaming {
            self.stream_state.is_streaming.store(true, Ordering::SeqCst);
            self.stream_state.reset_for_fresh_run();
        }
        Ok(())
    }

    pub fn steer(&mut self, prompt: &str) -> Result<(), String> {
        self.write_turn_with_behavior(prompt, Some(PiStreamingBehavior::Steer))
    }

    pub fn follow_up(&mut self, prompt: &str) -> Result<(), String> {
        self.write_turn_with_behavior(prompt, Some(PiStreamingBehavior::FollowUp))
    }

    pub fn respond_extension_ui(&self, response: &Value) -> Result<(), String> {
        if let Some(id) = response.get("id").and_then(Value::as_str) {
            if let Ok(mut pending) = self.stream_state.pending_ui_requests.lock() {
                pending.remove(id);
            }
        }
        self.rpc_ref()?.send_json(response)
    }

    pub fn cancel_extension_ui_request(&self, id: &str) -> Result<(), String> {
        self.respond_extension_ui(&pi_extension_ui_cancel_response(id))
    }

    pub fn state(&self) -> Option<PiRpcState> {
        self.state.lock().ok().and_then(|g| g.clone())
    }

    pub fn is_streaming(&self) -> bool {
        self.stream_state.is_streaming.load(Ordering::SeqCst)
    }

    pub fn is_provider_unconfigured(&self) -> bool {
        self.state
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|s| s.provider_unconfigured))
            .unwrap_or(false)
    }

    pub(super) fn rpc_ref(&self) -> Result<&JsonlRpcChild, String> {
        self.rpc
            .as_ref()
            .ok_or_else(|| "the pi RPC session has no active process".to_string())
    }

    fn current_provider(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|g| g.as_ref().and_then(|s| s.model.as_ref().map(|m| m.provider.clone())))
            .filter(|p| !p.trim().is_empty() && !p.eq_ignore_ascii_case("unknown"))
    }

    fn init_after_spawn(&mut self, rpc: JsonlRpcChild) -> Result<(), String> {
        self.stream_state
            .set_stdin_weak(Arc::downgrade(&rpc.stdin_handle()));
        self.rpc = Some(rpc);
        self.stopping = false;

        let state = match self.get_state() {
            Ok(state) => state,
            Err(err) => {
                if let Some(mut child) = self.rpc.take() {
                    child.stop_and_join();
                }
                return Err(err);
            }
        };

        if state.provider_unconfigured {
            if let Some(ref rpc_child) = self.rpc {
                rpc_child.push_event(TransportEvent::Notice(bounded_notice(
                    "pi reported unconfigured provider auth (`unknown`); sign in or configure a provider model",
                )));
            }
        }

        if let Some(desired_level) = self
            .controls
            .effort
            .as_deref()
            .and_then(normalize_pi_thinking_level)
        {
            if state.thinking_level.as_deref() != Some(desired_level) {
                if let Err(err) = self.set_thinking_level(desired_level) {
                    if let Some(ref rpc_child) = self.rpc {
                        rpc_child.push_event(TransportEvent::Notice(bounded_notice(&format!(
                            "pi could not apply thinking level `{desired_level}`: {err}"
                        ))));
                    }
                }
            }
        }

        self.spawns += 1;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn spawn_with_pipes(
        &mut self,
        spec: &TransportSpec,
        stdin: Box<dyn Write + Send>,
        stdout: Box<dyn Read + Send>,
        stderr: Option<Box<dyn Read + Send>>,
    ) -> Result<(), String> {
        if !spec.driver.trim().eq_ignore_ascii_case(PI_DRIVER) {
            return Err(format!("{} does not speak the pi RPC wire", spec.driver));
        }
        let stream_for_reader = Arc::clone(&self.stream_state);
        let auto_cancel = self.auto_cancel_extension_ui;
        let rpc = spawn_jsonl_rpc_from_pipes(
            stdin,
            stdout,
            stderr,
            JsonlRpcConfig::new(PI_DRIVER).with_default_timeout(PI_RPC_HANDSHAKE_TIMEOUT),
            move |line| handle_pi_incoming_line(line, &stream_for_reader, auto_cancel),
        );
        self.init_after_spawn(rpc)
    }
}

impl fmt::Debug for PiRpcSession {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PiRpcSession")
            .field("controls", &self.controls)
            .field("program", &self.program)
            .field("no_session", &self.no_session)
            .field("streaming_behavior", &self.streaming_behavior)
            .field("spawns", &self.spawns)
            .field("stopping", &self.stopping)
            .finish()
    }
}

impl SessionTransport for PiRpcSession {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if !spec.driver.trim().eq_ignore_ascii_case(PI_DRIVER) {
            return Err(format!("{} does not speak the pi RPC wire", spec.driver));
        }
        if let Some(ref mut existing) = self.rpc {
            if existing.is_alive() && !self.stopping {
                return Err("the pi RPC session already has a running process".to_string());
            }
            existing.stop_and_join();
            self.rpc = None;
        }

        let program = match self.program.clone() {
            Some(program) => program,
            None => resolve_pi_program()?,
        };
        if let Some(ref probe) = self.probe {
            if declaration(PI_DRIVER)
                .and_then(|declared| declared.version)
                .is_some()
            {
                verify_driver_version(PI_DRIVER, &program, probe.as_ref())?;
            }
        }

        let args = pi_rpc_args(&self.controls, spec.resume_handle.as_deref(), self.no_session);
        let cwd = spec
            .working_directory
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        let stream_for_reader = Arc::clone(&self.stream_state);
        let auto_cancel = self.auto_cancel_extension_ui;

        let rpc = spawn_jsonl_rpc(
            &program,
            &args,
            cwd,
            &spec.extra_env,
            JsonlRpcConfig::new(PI_DRIVER).with_default_timeout(PI_RPC_HANDSHAKE_TIMEOUT),
            move |line| handle_pi_incoming_line(line, &stream_for_reader, auto_cancel),
        )?;

        self.init_after_spawn(rpc)
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        if self.try_write_compact_turn(prompt)? { return Ok(()); } self.write_turn_with_behavior(prompt, None)
    }

    fn write_frame(&mut self, frame: &str) -> Result<(), String> {
        let trimmed = frame.trim();
        let pending_id_and_method = serde_json::from_str::<Value>(trimmed)
            .ok()
            .and_then(|val| super::jsonl_rpc::value_id_as_string(val.get("id")?))
            .and_then(|id| {
                self.stream_state
                    .pending_ui_requests
                    .lock()
                    .ok()
                    .and_then(|pending| pending.get(&id).cloned().map(|method| (id, method)))
            });

        if let Some((id, method)) = pending_id_and_method {
            if let Some(translated) = translate_client_frame_for_pi(trimmed, Some(&method)) {
                if let Ok(mut pending) = self.stream_state.pending_ui_requests.lock() {
                    pending.remove(&id);
                }
                return self.rpc_ref()?.send_json(&translated);
            }
        }

        self.rpc_ref()?.send_raw(trimmed)
    }

    fn interrupt(&mut self) -> Result<(), String> {
        if self.is_alive() {
            self.abort()?;
        }
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        self.stopping = true;
        self.stream_state.is_streaming.store(false, Ordering::SeqCst);
        if let Some(ref mut rpc) = self.rpc {
            rpc.stop();
        }
        Ok(())
    }

    fn spawn_count(&self) -> u32 {
        self.spawns
    }

    fn resume_handle(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|g| g.as_ref().and_then(PiRpcState::resume_handle))
    }

    fn drain(&mut self) -> Vec<TransportEvent> {
        self.rpc
            .as_mut()
            .map(JsonlRpcChild::drain_events)
            .unwrap_or_default()
    }

    fn is_alive(&self) -> bool {
        if self.spawns == 0 {
            return !self.stopping;
        }
        !self.stopping && self.rpc.as_ref().is_some_and(JsonlRpcChild::is_alive)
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
        if next.model != self.controls.model {
            let Some(model) = next
                .model
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return false;
            };
            if self.set_model(model).is_err() {
                return false;
            }
        }
        if next.effort != self.controls.effort {
            if let Some(level) = next
                .effort
                .as_deref()
                .and_then(normalize_pi_thinking_level)
            {
                if self.set_thinking_level(level).is_err() {
                    return false;
                }
            }
        }
        self.controls = next.clone();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::sync::mpsc;

    use crate::chat::session::SessionMode;
    use super::super::jsonl_rpc::test_pipes::pipe_pair;

    fn pi_spec() -> TransportSpec {
        TransportSpec {
            session_id: "thread-pi-1:1".to_string(),
            driver: "pi".to_string(),
            working_directory: Some(".".to_string()),
            mode: SessionMode::Persistent,
            recipe_revision: None,
            resume_handle: None,
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn pi_rpc_args_encodes_session_no_session_and_model_flags() {
        let controls = PersistentControls {
            model: Some("anthropic/claude-sonnet-4-5".to_string()),
            effort: Some("high".to_string()),
            permission_mode: None,
            orchestrator: None,
        };
        assert_eq!(
            pi_rpc_args(&controls, Some("/tmp/session.jsonl"), true),
            vec![
                "--mode",
                "rpc",
                "--session",
                "/tmp/session.jsonl",
                "--model",
                "anthropic/claude-sonnet-4-5"
            ]
        );
        assert_eq!(
            pi_rpc_args(&PersistentControls::default(), None, true),
            vec!["--mode", "rpc", "--no-session"]
        );
        assert_eq!(
            pi_rpc_args(&PersistentControls::default(), None, false),
            vec!["--mode", "rpc"]
        );
    }

    #[test]
    fn parse_get_state_extracts_fields_and_detects_unknown_provider_auth() {
        let configured = parse_pi_get_state_response(&json!({
            "type": "response",
            "id": "req-1",
            "command": "get_state",
            "success": true,
            "data": {
                "sessionFile": "/home/user/.pi/sessions/abc.jsonl",
                "sessionId": "abc",
                "model": {
                    "provider": "anthropic",
                    "id": "claude-sonnet-4-5",
                    "name": "Claude Sonnet 4.5"
                },
                "thinkingLevel": "medium",
                "isStreaming": false,
                "pendingMessageCount": 0
            }
        }))
        .unwrap();
        assert_eq!(
            configured.resume_handle().as_deref(),
            Some("/home/user/.pi/sessions/abc.jsonl")
        );
        assert_eq!(configured.session_id.as_deref(), Some("abc"));
        assert_eq!(configured.thinking_level.as_deref(), Some("medium"));
        assert!(!configured.provider_unconfigured);
        assert_eq!(configured.auth_state(), PiAuthState::Configured);
        assert_eq!(
            configured.model.as_ref().map(PiModelInfo::qualified_id).as_deref(),
            Some("anthropic/claude-sonnet-4-5")
        );

        let unknown_provider = parse_pi_get_state_response(&json!({
            "type": "response",
            "id": "req-2",
            "command": "get_state",
            "success": true,
            "data": {
                "sessionId": "xyz",
                "model": {
                    "provider": "unknown",
                    "id": "default"
                },
                "thinkingLevel": "off",
                "isStreaming": false
            }
        }))
        .unwrap();
        assert!(unknown_provider.provider_unconfigured);
        assert_eq!(unknown_provider.auth_state(), PiAuthState::Unconfigured);
        assert_eq!(unknown_provider.resume_handle().as_deref(), Some("xyz"));

        let no_model = parse_pi_get_state_response(&json!({
            "type": "response",
            "command": "get_state",
            "success": true,
            "data": { "sessionId": "only-id" }
        }))
        .unwrap();
        assert!(no_model.provider_unconfigured);
    }

    #[test]
    fn prompt_encoding_omits_id_and_selects_steer_vs_followup() {
        let idle = pi_prompt_request("hi there", None);
        assert_eq!(
            idle,
            json!({
                "type": "prompt",
                "message": "hi there",
                "images": []
            })
        );
        assert!(idle.get("id").is_none());
        assert!(idle.get("streamingBehavior").is_none());

        let steer = pi_prompt_request("redirect", Some(PiStreamingBehavior::Steer));
        assert_eq!(steer["streamingBehavior"], "steer");
        assert!(steer.get("id").is_none());

        let follow = pi_prompt_request("next", Some(PiStreamingBehavior::FollowUp));
        assert_eq!(follow["streamingBehavior"], "followUp");
        assert!(follow.get("id").is_none());
    }

    #[test]
    fn parse_message_update_handles_text_thinking_and_end_events() {
        let text_delta = parse_pi_rpc_line(
            &json!({
                "type": "message_update",
                "assistantMessageEvent": {
                    "type": "text_delta",
                    "contentIndex": 0,
                    "delta": "Hello "
                }
            })
            .to_string(),
        );
        assert_eq!(text_delta.events, vec![TransportEvent::Text("Hello ".to_string())]);
        assert!(text_delta.saw_text_delta);

        let text_end = parse_pi_rpc_line(
            &json!({
                "type": "message_update",
                "assistantMessageEvent": {
                    "type": "text_end",
                    "contentIndex": 0,
                    "content": "Hello world"
                }
            })
            .to_string(),
        );
        assert!(text_end.events.is_empty());
        assert_eq!(text_end.text_end_fallback.as_deref(), Some("Hello world"));

        let thinking_delta = parse_pi_rpc_line(
            &json!({
                "type": "message_update",
                "assistantMessageEvent": {
                    "type": "thinking_delta",
                    "contentIndex": 0,
                    "delta": "Let me inspect..."
                }
            })
            .to_string(),
        );
        assert!(thinking_delta.saw_thinking_delta);
        assert_eq!(thinking_delta.events.len(), 1);
        match &thinking_delta.events[0] {
            TransportEvent::Activity(raw) => {
                let parsed: Value = serde_json::from_str(raw).unwrap();
                assert_eq!(parsed["type"], "thought_delta");
                assert_eq!(parsed["text"], "Let me inspect...");
            }
            other => panic!("expected Activity, got {other:?}"),
        }

        let thinking_end = parse_pi_rpc_line(
            &json!({
                "type": "message_update",
                "assistantMessageEvent": {
                    "type": "thinking_end",
                    "content": "Full thought"
                }
            })
            .to_string(),
        );
        assert!(thinking_end.events.is_empty());
        assert_eq!(
            thinking_end.thinking_end_fallback.as_deref(),
            Some("Full thought")
        );
    }

    #[test]
    fn parse_message_end_error_usage_turn_end_and_agent_end() {
        let msg_err = parse_pi_rpc_line(
            &json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "stopReason": "error",
                    "errorMessage": "rate limit exceeded"
                }
            })
            .to_string(),
        );
        assert_eq!(msg_err.signal, Some(PiTurnSignal::TurnFailed));
        assert_eq!(
            msg_err.events,
            vec![TransportEvent::TurnFailed(
                "pi error: rate limit exceeded".to_string()
            )]
        );

        let turn_end = parse_pi_rpc_line(&json!({ "type": "turn_end" }).to_string());
        assert!(turn_end.events.is_empty());

        let agent_end = parse_pi_rpc_line(&json!({ "type": "agent_end", "messages": [] }).to_string());
        assert_eq!(agent_end.signal, Some(PiTurnSignal::AgentEnd));
        assert_eq!(agent_end.events, vec![TransportEvent::TurnEnded]);

        let usage_end = parse_pi_rpc_line(
            &json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "stopReason": "stop",
                    "usage": { "input": 120, "output": 45, "cacheRead": 30 }
                }
            })
            .to_string(),
        );
        assert_eq!(usage_end.events.len(), 1);
        match &usage_end.events[0] {
            TransportEvent::Activity(raw) => {
                let val: Value = serde_json::from_str(raw).unwrap();
                assert_eq!(val["type"], "usage_update");
                assert_eq!(val["usage"]["inputTokens"], 120);
                assert_eq!(val["usage"]["outputTokens"], 45);
                assert_eq!(val["usage"]["cachedReadTokens"], 30);
            }
            other => panic!("expected Activity usage_update, got {other:?}"),
        }
    }

    #[test]
    fn parse_tool_execution_start_update_end_maps_to_tool_activities() {
        let start = parse_pi_rpc_line(
            &json!({
                "type": "tool_execution_start",
                "toolCallId": "call_1",
                "toolName": "bash",
                "args": { "command": "ls -la" }
            })
            .to_string(),
        );
        let TransportEvent::Activity(start_raw) = &start.events[0] else {
            panic!("expected Activity");
        };
        let start_val: Value = serde_json::from_str(start_raw).unwrap();
        assert_eq!(start_val["type"], "tool_call");
        assert_eq!(start_val["toolCallId"], "call_1");
        assert_eq!(start_val["toolName"], "bash");
        assert_eq!(start_val["status"], "inProgress");
        assert_eq!(start_val["rawInput"]["command"], "ls -la");

        let update = parse_pi_rpc_line(
            &json!({
                "type": "tool_execution_update",
                "toolCallId": "call_1",
                "toolName": "bash",
                "partialResult": {
                    "content": [{ "type": "text", "text": "file1\nfile2" }]
                }
            })
            .to_string(),
        );
        let TransportEvent::Activity(upd_raw) = &update.events[0] else {
            panic!("expected Activity");
        };
        let upd_val: Value = serde_json::from_str(upd_raw).unwrap();
        assert_eq!(upd_val["type"], "tool_call_update");
        assert_eq!(upd_val["status"], "inProgress");
        assert_eq!(upd_val["rawOutput"], "file1\nfile2");

        let end = parse_pi_rpc_line(
            &json!({
                "type": "tool_execution_end",
                "toolCallId": "call_1",
                "toolName": "bash",
                "result": {
                    "content": [{ "type": "text", "text": "exit status 1" }]
                },
                "isError": true
            })
            .to_string(),
        );
        let TransportEvent::Activity(end_raw) = &end.events[0] else {
            panic!("expected Activity");
        };
        let end_val: Value = serde_json::from_str(end_raw).unwrap();
        assert_eq!(end_val["type"], "tool_call_update");
        assert_eq!(end_val["status"], "failed");
        assert_eq!(end_val["isError"], true);
        assert_eq!(end_val["rawOutput"], "exit status 1");
    }

    #[test]
    fn parse_auto_compaction_and_auto_retry_events_emit_notices() {
        let comp_start = parse_pi_rpc_line(
            &json!({ "type": "auto_compaction_start", "reason": "threshold" }).to_string(),
        );
        assert!(matches!(
            &comp_start.events[0],
            TransportEvent::Notice(msg) if msg.contains("auto-compaction") && msg.contains("threshold")
        ));

        let comp_end = parse_pi_rpc_line(
            &json!({
                "type": "auto_compaction_end",
                "aborted": false,
                "result": { "tokensBefore": 42000 }
            })
            .to_string(),
        );
        assert!(matches!(
            &comp_end.events[0],
            TransportEvent::Notice(msg) if msg.contains("42000")
        ));

        let retry = parse_pi_rpc_line(
            &json!({
                "type": "auto_retry_start",
                "attempt": 2,
                "maxAttempts": 3,
                "delayMs": 1500,
                "errorMessage": "overloaded"
            })
            .to_string(),
        );
        assert!(matches!(
            &retry.events[0],
            TransportEvent::Notice(msg)
                if msg.contains("2/3") && msg.contains("1500 ms") && msg.contains("overloaded")
        ));
    }

    #[test]
    fn parse_extension_ui_request_forwards_dialogs_notices_and_translates_replies() {
        let confirm = parse_pi_rpc_line(
            &json!({
                "type": "extension_ui_request",
                "id": "ui-1",
                "method": "confirm",
                "title": "Deploy",
                "message": "Continue?"
            })
            .to_string(),
        );
        assert_eq!(
            confirm.extension_ui_prompt,
            Some(PiExtensionUiPrompt {
                id: "ui-1".to_string(),
                method: "confirm".to_string()
            })
        );
        let TransportEvent::Activity(confirm_raw) = &confirm.events[0] else {
            panic!("expected Activity");
        };
        let confirm_val: Value = serde_json::from_str(confirm_raw).unwrap();
        assert_eq!(confirm_val["method"], "session/request_permission");
        assert_eq!(confirm_val["params"]["id"], "ui-1");

        let translated_confirm = translate_client_frame_for_pi(
            &json!({
                "jsonrpc": "2.0",
                "id": "ui-1",
                "result": { "outcome": { "optionId": "confirm" } }
            })
            .to_string(),
            Some("confirm"),
        )
        .unwrap();
        assert_eq!(
            translated_confirm,
            json!({
                "type": "extension_ui_response",
                "id": "ui-1",
                "confirmed": true
            })
        );

        let select = parse_pi_rpc_line(
            &json!({
                "type": "extension_ui_request",
                "id": "ui-2",
                "method": "select",
                "title": "Choose",
                "options": ["opt-a", "opt-b"]
            })
            .to_string(),
        );
        assert_eq!(
            select.extension_ui_prompt,
            Some(PiExtensionUiPrompt {
                id: "ui-2".to_string(),
                method: "select".to_string()
            })
        );
        let TransportEvent::Activity(select_raw) = &select.events[0] else {
            panic!("expected Activity");
        };
        let select_val: Value = serde_json::from_str(select_raw).unwrap();
        assert_eq!(select_val["method"], "AskUserQuestion");

        let translated_select = translate_client_frame_for_pi(
            &json!({
                "jsonrpc": "2.0",
                "id": "ui-2",
                "result": { "answers": { "q0": { "answers": ["opt-b"] } } }
            })
            .to_string(),
            Some("select"),
        )
        .unwrap();
        assert_eq!(
            translated_select,
            json!({
                "type": "extension_ui_response",
                "id": "ui-2",
                "value": "opt-b"
            })
        );

        let notify = parse_pi_rpc_line(
            &json!({
                "type": "extension_ui_request",
                "id": "ui-3",
                "method": "notify",
                "notifyType": "info",
                "message": "Synced"
            })
            .to_string(),
        );
        assert!(notify.extension_ui_prompt.is_none());
        assert_eq!(
            notify.events,
            vec![TransportEvent::Notice(
                "pi extension: [info] Synced".to_string()
            )]
        );
    }

    #[test]
    fn live_pi_rpc_session_handshake_steer_controls_abort_and_error_dedupe() {
        let (client_stdin, server_rx) = pipe_pair();
        let (mut server_stdout, client_stdout) = pipe_pair();
        let (sent_tx, sent_rx) = mpsc::channel::<Value>();

        let server_thread = std::thread::spawn(move || {
            let mut reader = BufReader::new(server_rx);
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let req: Value = serde_json::from_str(line.trim()).unwrap();
                let _ = sent_tx.send(req.clone());
                match req.get("type").and_then(Value::as_str).unwrap_or("") {
                    "get_state" => {
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "response",
                                "id": req["id"],
                                "command": "get_state",
                                "success": true,
                                "data": {
                                    "sessionFile": "/tmp/pi-sess-1.jsonl",
                                    "sessionId": "pi-sess-1",
                                    "model": { "provider": "unknown", "id": "default" },
                                    "thinkingLevel": "low",
                                    "isStreaming": false
                                }
                            }),
                        )
                        .unwrap();
                    }
                    "set_model" | "set_thinking_level" => {
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "response",
                                "id": req["id"],
                                "command": req["type"],
                                "success": true
                            }),
                        )
                        .unwrap();
                    }
                    "prompt" => {
                        if req.get("streamingBehavior").is_none() {
                            // First turn: emit agent_start, text_delta, extension_ui_request, and text_end.
                            send_json_line(&mut server_stdout, &json!({ "type": "agent_start" }))
                                .unwrap();
                            send_json_line(
                                &mut server_stdout,
                                &json!({
                                    "type": "message_update",
                                    "assistantMessageEvent": { "type": "text_delta", "delta": "part1" }
                                }),
                            )
                            .unwrap();
                            send_json_line(
                                &mut server_stdout,
                                &json!({
                                    "type": "message_update",
                                    "assistantMessageEvent": { "type": "text_end", "content": "part1" }
                                }),
                            )
                            .unwrap();
                            send_json_line(
                                &mut server_stdout,
                                &json!({
                                    "type": "extension_ui_request",
                                    "id": "ui-live-1",
                                    "method": "confirm",
                                    "title": "Proceed",
                                    "message": "Run tool?"
                                }),
                            )
                            .unwrap();
                        } else {
                            // Steered turn fails in message_end followed by agent_end.
                            send_json_line(
                                &mut server_stdout,
                                &json!({
                                    "type": "message_end",
                                    "message": {
                                        "role": "assistant",
                                        "stopReason": "error",
                                        "errorMessage": "provider aborted"
                                    }
                                }),
                            )
                            .unwrap();
                            send_json_line(&mut server_stdout, &json!({ "type": "agent_end" }))
                                .unwrap();
                        }
                    }
                    "abort" => {
                        // Also test text_end fallback when no text_delta preceded it.
                        send_json_line(
                            &mut server_stdout,
                            &json!({ "type": "message_start" }),
                        )
                        .unwrap();
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "message_update",
                                "assistantMessageEvent": { "type": "text_end", "content": "fallback" }
                            }),
                        )
                        .unwrap();
                        send_json_line(&mut server_stdout, &json!({ "type": "agent_end" }))
                            .unwrap();
                    }
                    _ => {}
                }
            }
        });

        let controls = PersistentControls {
            model: Some("anthropic/claude-sonnet-4-5".to_string()),
            effort: Some("high".to_string()),
            permission_mode: None,
            orchestrator: None,
        };
        let mut session = PiRpcSession::new(controls.clone());
        session
            .spawn_with_pipes(
                &pi_spec(),
                Box::new(client_stdin),
                Box::new(client_stdout),
                None,
            )
            .unwrap();

        assert_eq!(session.spawn_count(), 1);
        assert!(session.is_alive());
        assert_eq!(
            session.resume_handle().as_deref(),
            Some("/tmp/pi-sess-1.jsonl")
        );
        assert!(session.is_provider_unconfigured());

        // First prompt: idle -> no streamingBehavior, no id.
        session.write_turn("hello").unwrap();
        assert!(session.is_streaming());

        // Drain until we see the extension_ui_request activity, ensuring reader caught up.
        let mut seen = Vec::new();
        for _ in 0..40 {
            seen.extend(session.drain());
            if seen.iter().any(|ev| {
                matches!(ev, TransportEvent::Activity(raw) if raw.contains("ui-live-1"))
            }) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(seen
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Notice(m) if m.contains("unconfigured provider auth"))));
        assert_eq!(
            seen.iter()
                .filter(|ev| matches!(ev, TransportEvent::Text(t) if t == "part1"))
                .count(),
            1,
            "text_end must not duplicate text already streamed via text_delta"
        );

        // Reply to extension_ui_request via SessionTransport::write_frame.
        session
            .write_frame(
                &json!({
                    "jsonrpc": "2.0",
                    "id": "ui-live-1",
                    "result": { "outcome": { "optionId": "confirm" } }
                })
                .to_string(),
            )
            .unwrap();

        // Second prompt while streaming -> emits streamingBehavior: "steer", no id.
        session.write_turn("steer now").unwrap();
        let mut after_steer = Vec::new();
        for _ in 0..40 {
            after_steer.extend(session.drain());
            if after_steer
                .iter()
                .any(|ev| matches!(ev, TransportEvent::TurnFailed(_)))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        // Give reader a moment to process trailing agent_end if not yet drained.
        std::thread::sleep(Duration::from_millis(20));
        after_steer.extend(session.drain());
        assert!(after_steer
            .iter()
            .any(|ev| matches!(ev, TransportEvent::TurnFailed(m) if m.contains("provider aborted"))));
        assert!(
            !after_steer
                .iter()
                .any(|ev| matches!(ev, TransportEvent::TurnEnded)),
            "agent_end after message_end error must not emit a duplicate TurnEnded"
        );
        assert!(!session.is_streaming());

        // Live update_controls sends set_model + set_thinking_level without respawn.
        let next_controls = PersistentControls {
            model: Some("openai/gpt-5".to_string()),
            effort: Some("medium".to_string()),
            permission_mode: None,
            orchestrator: None,
        };
        assert!(session.update_controls(&next_controls));

        // Interrupt sends abort and keeps process alive until stop().
        session.interrupt().unwrap();
        let mut after_abort = Vec::new();
        for _ in 0..40 {
            after_abort.extend(session.drain());
            if after_abort
                .iter()
                .any(|ev| matches!(ev, TransportEvent::TurnEnded))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(after_abort
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Text(t) if t == "fallback")));

        session.stop().unwrap();
        server_thread.join().unwrap();

        let recorded: Vec<Value> = sent_rx.try_iter().collect();
        assert_eq!(recorded[0]["type"], "get_state");
        assert_eq!(recorded[1]["type"], "set_thinking_level");
        assert_eq!(recorded[1]["level"], "high");
        assert_eq!(recorded[2]["type"], "prompt");
        assert!(recorded[2].get("id").is_none());
        assert!(recorded[2].get("streamingBehavior").is_none());
        assert_eq!(recorded[3]["type"], "extension_ui_response");
        assert_eq!(recorded[3]["id"], "ui-live-1");
        assert_eq!(recorded[3]["confirmed"], true);
        assert_eq!(recorded[4]["type"], "prompt");
        assert_eq!(recorded[4]["streamingBehavior"], "steer");
        assert!(recorded[4].get("id").is_none());
        assert_eq!(recorded[5]["type"], "set_model");
        assert_eq!(recorded[5]["provider"], "openai");
        assert_eq!(recorded[5]["modelId"], "gpt-5");
        assert_eq!(recorded[6]["type"], "set_thinking_level");
        assert_eq!(recorded[6]["level"], "medium");
        assert_eq!(recorded[7]["type"], "abort");
    }

    #[test]
    fn live_pi_rpc_session_followup_models_commands_compact_and_auto_cancel_ui() {
        let (client_stdin, server_rx) = pipe_pair();
        let (mut server_stdout, client_stdout) = pipe_pair();
        let (sent_tx, sent_rx) = mpsc::channel::<Value>();

        let server_thread = std::thread::spawn(move || {
            let mut reader = BufReader::new(server_rx);
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let req: Value = serde_json::from_str(line.trim()).unwrap();
                let _ = sent_tx.send(req.clone());
                match req.get("type").and_then(Value::as_str).unwrap_or("") {
                    "get_state" => {
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "response",
                                "id": req["id"],
                                "command": "get_state",
                                "success": true,
                                "data": {
                                    "sessionId": "pi-sess-2",
                                    "model": { "provider": "openai", "id": "gpt-5" },
                                    "thinkingLevel": "medium",
                                    "isStreaming": true
                                }
                            }),
                        )
                        .unwrap();
                    }
                    "get_available_models" => {
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "response",
                                "id": req["id"],
                                "command": "get_available_models",
                                "success": true,
                                "data": {
                                    "models": [{ "provider": "openai", "id": "gpt-5", "name": "GPT-5" }]
                                }
                            }),
                        )
                        .unwrap();
                    }
                    "get_commands" => {
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "response",
                                "id": req["id"],
                                "command": "get_commands",
                                "success": true,
                                "data": {
                                    "commands": [{ "name": "compact", "description": "Compact context", "source": "builtin" }]
                                }
                            }),
                        )
                        .unwrap();
                    }
                    "compact" => {
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "response",
                                "id": req["id"],
                                "command": "compact",
                                "success": true
                            }),
                        )
                        .unwrap();
                    }
                    "prompt" => {
                        send_json_line(
                            &mut server_stdout,
                            &json!({
                                "type": "extension_ui_request",
                                "id": "ui-auto-1",
                                "method": "input",
                                "title": "Need token"
                            }),
                        )
                        .unwrap();
                    }
                    _ => {}
                }
            }
        });

        let mut session = PiRpcSession::new(PersistentControls::default())
            .with_streaming_behavior(PiStreamingBehavior::FollowUp)
            .with_auto_cancel_extension_ui(true)
            .with_no_session(true);
        session
            .spawn_with_pipes(
                &pi_spec(),
                Box::new(client_stdin),
                Box::new(client_stdout),
                None,
            )
            .unwrap();

        let models = session.get_available_models().unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].qualified_id(), "openai/gpt-5");

        let commands = session.get_commands().unwrap();
        assert_eq!(commands[0].name, "compact");

        session.compact(Some("preserve decisions")).unwrap();
        assert!(session.is_streaming());
        session.write_turn("follow-up msg").unwrap();

        let mut drained = Vec::new();
        for _ in 0..40 {
            drained.extend(session.drain());
            if drained
                .iter()
                .any(|ev| matches!(ev, TransportEvent::Notice(m) if m.contains("auto-cancelled")))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(drained
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Notice(m) if m.contains("ui-auto-1"))));

        session.stop().unwrap();
        server_thread.join().unwrap();

        let recorded: Vec<Value> = sent_rx.try_iter().collect();
        let prompt_msg = recorded.iter().find(|v| v["type"] == "prompt").unwrap();
        assert_eq!(prompt_msg["streamingBehavior"], "followUp");
        assert!(prompt_msg.get("id").is_none());

        let cancel_msg = recorded
            .iter()
            .find(|v| v["type"] == "extension_ui_response")
            .unwrap();
        assert_eq!(cancel_msg["id"], "ui-auto-1");
        assert_eq!(cancel_msg["cancelled"], true);
    }
}
