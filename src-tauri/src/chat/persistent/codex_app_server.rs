//! Bidirectional NDJSON JSON-RPC 2.0 adapter and runtime probe for `codex app-server`.
//!
//! `CodexAppServerSession` implements [`SessionTransport`] over a long-lived
//! `codex app-server` child process:
//! - Handshake: `initialize` (`experimentalApi: true`) -> response -> `initialized`.
//! - Thread lifecycle: `thread/start` or `thread/resume` -> stores `thread_id` as `resume_handle()`.
//! - Turn lifecycle: `turn/start`, mid-turn `turn/steer`, and `turn/interrupt`.
//! - Streaming & reverse requests: normalizes deltas/items/completion into
//!   [`TransportEvent`], preserves exact JSON `id` types (`String` vs `Number`)
//!   for server-initiated approval/question/elicitation requests, and exposes
//!   `write_frame` for replies.
//!
//! [`probe_codex_app_server`] and [`probe_codex_app_server_help`] remain
//! available for runtime capability/schema probing.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::chat::drivers::{
    declaration, parse_version, DriverProbe, DriverVersion, SystemDriverProbe, Version,
    CODEX_APP_SERVER_GAP,
};
use crate::chat::runtime::bounded_notice;
use crate::chat::session::{
    PersistentControls, SessionTransport, TransportEvent, TransportSpec,
};
use crate::chat::utils::{chat_log, resolve_bin, resolve_codex_bin};
use crate::hidden_exec::{spawn_streaming_with_owned_env, HiddenChild};

use super::controls::{frame_schema, push_bounded, read_tail, tail_detail};

/// Maximum time to wait for synchronous `codex app-server` handshake RPC responses
/// (`initialize`, `thread/start`, `thread/resume`).
pub const CODEX_APP_SERVER_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Subcommand arguments used to spawn the long-lived `codex app-server` process.
const CODEX_APP_SERVER_SPAWN_ARGS: [&str; 1] = ["app-server"];

/// Bounded wait in `interrupt()` if `turn/start` was just sent and `turn/started`
/// has not yet populated `active_turn_id`.
const CODEX_INTERRUPT_WAIT_TIMEOUT: Duration = Duration::from_millis(500);

/// Maximum number of unanswered reverse server request IDs retained for exact JSON
/// ID type preservation (`String` vs `Number`) on `write_frame`.
const MAX_PENDING_SERVER_REQUEST_IDS: usize = 512;

/// Maximum number of unhandled synchronous RPC responses buffered before evicting oldest.
const MAX_BUFFERED_RPC_RESPONSES: usize = 128;

/// Documented user-turn JSON-RPC method identifiers that prove a runtime schema
/// exposes an explicit turn submission frame rather than transport/schema tooling alone.
const EXPLICIT_TURN_METHODS: &[&str] = &[
    "turn/start",
    "turn/send",
    "turn/submit",
    "turn/create",
    "turn/run",
    "turn.start",
    "turn.send",
    "turn.submit",
    "turn.create",
    "turn.run",
    "session/prompt",
    "session/turn",
    "session/turn/start",
    "thread/turn/start",
    "thread/turn",
    "user/turn",
    "user_turn/start",
    "conversation/turn",
    "sendUserTurn",
];

/// Result of probing `codex app-server` capability output at runtime.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodexAppServerProbeResult {
    UnsupportedGap { detail: String },
    Verified {
        schema_version: Option<String>,
        turn_method: String,
    },
}

impl CodexAppServerProbeResult {
    pub fn is_verified(&self) -> bool {
        matches!(self, Self::Verified { .. })
    }
}

fn app_server_probe_evidence() -> DriverVersion {
    let base = declaration("codex").and_then(|d| d.version);
    DriverVersion {
        probe_args: vec!["app-server", "--help"],
        observed: base
            .as_ref()
            .map(|v| v.observed)
            .unwrap_or_else(|| Version::new(0, 163, 0)),
        minimum: base
            .as_ref()
            .map(|v| v.minimum)
            .unwrap_or_else(|| Version::new(0, 163, 0)),
        fixture: base
            .map(|v| v.fixture)
            .unwrap_or("tests/fixtures/driver-codex.version.txt"),
    }
}

fn contains_ascii_word(haystack: &str, needle: &str) -> bool {
    let mut start = 0;
    while let Some(offset) = haystack[start..].find(needle) {
        let idx = start + offset;
        let end = idx + needle.len();
        let left_ok = haystack[..idx]
            .chars()
            .next_back()
            .map_or(true, |c| !c.is_ascii_alphanumeric() && c != '-' && c != '_');
        let right_ok = haystack[end..]
            .chars()
            .next()
            .map_or(true, |c| !c.is_ascii_alphanumeric() && c != '-' && c != '_');
        if left_ok && right_ok {
            return true;
        }
        start = end;
    }
    false
}

fn documents_stdio_app_server_transport(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    let has_stdio = lower.contains("stdio://") || contains_ascii_word(&lower, "stdio");
    let has_rpc_or_server = lower.contains("app-server")
        || lower.contains("app_server")
        || lower.contains("json-rpc")
        || lower.contains("jsonrpc");
    has_stdio && has_rpc_or_server
}

fn match_explicit_turn_method(candidate: &str) -> Option<String> {
    let trimmed = candidate.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        return None;
    }
    EXPLICIT_TURN_METHODS
        .iter()
        .find(|known| trimmed.eq_ignore_ascii_case(known))
        .map(|_| trimmed.to_string())
}

fn extract_turn_method_from_json(value: &Value, depth: usize) -> Option<String> {
    if depth > 24 {
        return None;
    }
    match value {
        Value::Object(map) => {
            for key in ["method", "const", "name", "requestMethod", "request_method"] {
                if let Some(raw) = map.get(key).and_then(Value::as_str) {
                    if let Some(found) = match_explicit_turn_method(raw) {
                        return Some(found);
                    }
                }
            }
            if let Some(Value::Array(items)) = map.get("enum") {
                for item in items {
                    if let Some(raw) = item.as_str() {
                        if let Some(found) = match_explicit_turn_method(raw) {
                            return Some(found);
                        }
                    }
                }
            }
            for container_key in ["methods", "requests"] {
                if let Some(container) = map.get(container_key) {
                    match container {
                        Value::Object(methods) => {
                            for method_name in methods.keys() {
                                if let Some(found) = match_explicit_turn_method(method_name) {
                                    return Some(found);
                                }
                            }
                        }
                        Value::Array(methods) => {
                            for item in methods {
                                if let Some(raw) = item.as_str() {
                                    if let Some(found) = match_explicit_turn_method(raw) {
                                        return Some(found);
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            for child in map.values() {
                if let Some(found) = extract_turn_method_from_json(child, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(items) => {
            for item in items {
                if let Some(found) = extract_turn_method_from_json(item, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_turn_method_from_text(raw: &str) -> Option<String> {
    for token in raw.split(|c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '"' | '\'' | '`' | ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}' | ':' | '='
            )
    }) {
        if let Some(found) = match_explicit_turn_method(token) {
            return Some(found);
        }
    }
    None
}

fn version_value_to_string(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn extract_schema_version_from_json(value: &Value, depth: usize) -> Option<String> {
    if depth > 8 {
        return None;
    }
    match value {
        Value::Object(map) => {
            for key in ["schemaVersion", "schema_version", "protocolVersion", "version"] {
                if let Some(found) = map.get(key).and_then(version_value_to_string) {
                    return Some(found);
                }
            }
            for child in map.values() {
                if let Some(found) = extract_schema_version_from_json(child, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(items) => {
            for item in items {
                if let Some(found) = extract_schema_version_from_json(item, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_schema_version(raw: &str, json_val: Option<&Value>) -> Option<String> {
    if let Some(val) = json_val {
        if let Some(ver) = extract_schema_version_from_json(val, 0) {
            return Some(ver);
        }
    }
    parse_version(raw).map(|ver| ver.to_string())
}

/// Checks whether a `codex app-server --help` or generated schema output
/// explicitly documents BOTH stdio JSON-RPC app-server transport AND a
/// verified user-turn request method. Fails closed with [`CODEX_APP_SERVER_GAP`]
/// whenever only transport or schema tooling is present.
pub fn probe_codex_app_server_help(help_or_schema: &str) -> CodexAppServerProbeResult {
    let trimmed = help_or_schema.trim();
    if trimmed.is_empty() || !documents_stdio_app_server_transport(trimmed) {
        return CodexAppServerProbeResult::UnsupportedGap {
            detail: CODEX_APP_SERVER_GAP.to_string(),
        };
    }

    let parsed_json = serde_json::from_str::<Value>(trimmed).ok();
    let turn_method = parsed_json
        .as_ref()
        .and_then(|val| extract_turn_method_from_json(val, 0))
        .or_else(|| extract_turn_method_from_text(trimmed));

    match turn_method {
        Some(turn_method) => CodexAppServerProbeResult::Verified {
            schema_version: extract_schema_version(trimmed, parsed_json.as_ref()),
            turn_method,
        },
        None => CodexAppServerProbeResult::UnsupportedGap {
            detail: CODEX_APP_SERVER_GAP.to_string(),
        },
    }
}

/// Executes `codex app-server --help` via the provided [`DriverProbe`] and
/// fails closed to [`CodexAppServerProbeResult::UnsupportedGap`] on any error
/// or unverified help output.
pub fn probe_codex_app_server(
    program: &Path,
    probe: &dyn DriverProbe,
) -> CodexAppServerProbeResult {
    let evidence = app_server_probe_evidence();
    match probe.probe("codex", program, &evidence) {
        Ok(raw) => {
            let result = probe_codex_app_server_help(&raw);
            if matches!(result, CodexAppServerProbeResult::UnsupportedGap { .. }) {
                chat_log(&format!(
                    "codex app-server probe stayed fail-closed for {}: no verified user-turn request frame",
                    program.display()
                ));
            }
            result
        }
        Err(err) => {
            chat_log(&format!(
                "codex app-server probe failed closed for {}: {err}",
                program.display()
            ));
            CodexAppServerProbeResult::UnsupportedGap {
                detail: CODEX_APP_SERVER_GAP.to_string(),
            }
        }
    }
}

/// Resolves the Codex CLI launcher for `codex app-server`.
pub fn resolve_codex_app_server_program() -> Result<PathBuf, String> {
    resolve_codex_bin()
        .or_else(|| resolve_bin("codex", &[]))
        .ok_or_else(|| {
            "codex is not installed; a persistent codex app-server session cannot start without it"
                .to_string()
        })
}

/// Codex `app-server` approval, sandbox, and collaboration settings mapped from
/// Kite's [`PersistentControls::permission_mode`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexPermissionSettings {
    pub approval_policy: &'static str,
    pub sandbox: &'static str,
    pub sandbox_policy_type: &'static str,
    pub collaboration_mode: &'static str,
}

/// Maps Kite permission modes (`readOnly`, `acceptEdits`, `fullAccess`, etc.)
/// onto `codex app-server` policy fields.
pub fn codex_permission_settings(permission_mode: Option<&str>) -> CodexPermissionSettings {
    let normalized = permission_mode
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match normalized.as_str() {
        "fullaccess" | "full-access" | "full_access" | "bypasspermissions" | "dontask" => {
            CodexPermissionSettings {
                approval_policy: "never",
                sandbox: "danger-full-access",
                sandbox_policy_type: "dangerFullAccess",
                collaboration_mode: "default",
            }
        }
        "readonly" | "read-only" | "read_only" | "plan" => CodexPermissionSettings {
            approval_policy: "on-request",
            sandbox: "read-only",
            sandbox_policy_type: "readOnly",
            collaboration_mode: "plan",
        },
        _ => CodexPermissionSettings {
            approval_policy: "on-request",
            sandbox: "workspace-write",
            sandbox_policy_type: "workspaceWrite",
            collaboration_mode: "default",
        },
    }
}

fn trimmed_control(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn normalize_codex_effort(raw: Option<&str>) -> Option<String> {
    let trimmed = raw.map(str::trim).filter(|s| !s.is_empty())?;
    match trimmed.to_ascii_lowercase().as_str() {
        "minimal" => Some("low".to_string()),
        "x-high" | "extra-high" | "extra_high" | "extra high" | "very-high" | "very_high" | "very high" | "extra" | "overthinking" | "overthink" | "max" | "ultra" => Some("xhigh".to_string()),
        _ => Some(trimmed.to_string()),
    }
}

fn rpc_request_line(id: u64, method: &str, params: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })
    .to_string()
}

/// Builds the `initialize` JSON-RPC 2.0 request frame for `codex app-server`.
pub fn codex_initialize_line(id: u64) -> String {
    rpc_request_line(
        id,
        "initialize",
        json!({
            "clientInfo": {
                "name": "kite_desktop",
                "title": "Kite",
                "version": env!("CARGO_PKG_VERSION"),
            },
            "capabilities": {
                "experimentalApi": true,
            }
        }),
    )
}

/// Builds the `initialized` JSON-RPC 2.0 notification frame (no `id`).
pub fn codex_initialized_notification_line() -> String {
    json!({
        "jsonrpc": "2.0",
        "method": "initialized",
    })
    .to_string()
}

/// Builds a `thread/start` JSON-RPC 2.0 request frame.
pub fn codex_thread_start_line(
    id: u64,
    cwd: &str,
    controls: &PersistentControls,
) -> String {
    let perm = codex_permission_settings(controls.permission_mode.as_deref());
    let mut params = Map::new();
    params.insert("cwd".to_string(), json!(cwd));
    params.insert("approvalPolicy".to_string(), json!(perm.approval_policy));
    params.insert("sandbox".to_string(), json!(perm.sandbox));
    if let Some(model) = trimmed_control(&controls.model) { params.insert("model".to_string(), json!(model)); }
    crate::chat::runtime::compaction_settings::apply_codex_background_compaction_param(&mut params);
    rpc_request_line(id, "thread/start", Value::Object(params))
}

/// Builds a `thread/resume` JSON-RPC 2.0 request frame.
pub fn codex_thread_resume_line(
    id: u64,
    thread_id: &str,
    cwd: Option<&str>,
    controls: &PersistentControls,
) -> String {
    let perm = codex_permission_settings(controls.permission_mode.as_deref());
    let mut params = Map::new();
    params.insert("threadId".to_string(), json!(thread_id));
    if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        params.insert("cwd".to_string(), json!(dir));
    }
    if let Some(model) = trimmed_control(&controls.model) {
        params.insert("model".to_string(), json!(model));
    }
    params.insert("approvalPolicy".to_string(), json!(perm.approval_policy));
    params.insert("sandbox".to_string(), json!(perm.sandbox));
    rpc_request_line(id, "thread/resume", Value::Object(params))
}

/// Builds a `turn/start` JSON-RPC 2.0 request frame.
pub fn codex_turn_start_line(
    id: u64,
    thread_id: &str,
    controls: &PersistentControls,
    prompt: &str,
) -> String {
    let perm = codex_permission_settings(controls.permission_mode.as_deref());
    let model = trimmed_control(&controls.model);
    let effort = normalize_codex_effort(controls.effort.as_deref());

    let mut params = Map::new();
    params.insert("threadId".to_string(), json!(thread_id));
    params.insert(
        "input".to_string(),
        json!([{ "type": "text", "text": prompt }]),
    );
    params.insert("approvalPolicy".to_string(), json!(perm.approval_policy));
    params.insert(
        "sandboxPolicy".to_string(),
        json!({ "type": perm.sandbox_policy_type }),
    );
    if let Some(model) = model {
        params.insert("model".to_string(), json!(model));
    }
    if let Some(ref effort) = effort {
        params.insert("effort".to_string(), json!(effort));
    }
    params.insert(
        "collaborationMode".to_string(),
        json!({
            "mode": perm.collaboration_mode,
            "settings": {
                "model": model,
                "reasoning_effort": effort,
                "developer_instructions": Value::Null,
            }
        }),
    );

    rpc_request_line(id, "turn/start", Value::Object(params))
}

/// Builds a `turn/steer` JSON-RPC 2.0 request frame for an active turn.
pub fn codex_turn_steer_line(
    id: u64,
    thread_id: &str,
    expected_turn_id: &str,
    prompt: &str,
) -> String {
    rpc_request_line(
        id,
        "turn/steer",
        json!({
            "threadId": thread_id,
            "expectedTurnId": expected_turn_id,
            "input": [{ "type": "text", "text": prompt }],
        }),
    )
}

/// Builds a `turn/interrupt` JSON-RPC 2.0 request frame.
pub fn codex_turn_interrupt_line(id: u64, thread_id: &str, turn_id: &str) -> String {
    rpc_request_line(
        id,
        "turn/interrupt",
        json!({
            "threadId": thread_id,
            "turnId": turn_id,
        }),
    )
}

#[allow(dead_code)]
fn validate_rpc_id(id: &Value) -> Result<&Value, String> {
    match id {
        Value::Number(_) => Ok(id),
        Value::String(s) if !s.trim().is_empty() => Ok(id),
        _ => Err("reverse server request id must be a non-empty JSON string or number".to_string()),
    }
}

/// Serializes a JSON-RPC 2.0 result reply preserving the exact `Value::String`
/// or `Value::Number` request `id`.
#[allow(dead_code)]
pub fn codex_rpc_result_reply(id: &Value, result: Value) -> Result<String, String> {
    let valid_id = validate_rpc_id(id)?;
    Ok(json!({
        "jsonrpc": "2.0",
        "id": valid_id,
        "result": result,
    })
    .to_string())
}

/// Serializes a JSON-RPC 2.0 error reply preserving the exact `Value::String`
/// or `Value::Number` request `id`.
#[allow(dead_code)]
pub fn codex_rpc_error_reply(id: &Value, code: i64, message: &str) -> Result<String, String> {
    let valid_id = validate_rpc_id(id)?;
    Ok(json!({
        "jsonrpc": "2.0",
        "id": valid_id,
        "error": {
            "code": code,
            "message": message,
        }
    })
    .to_string())
}

/// Serializes a `codex app-server` approval reply (`accept`, `acceptForSession`,
/// `decline`, or `cancel`) preserving exact request `id` type.
#[allow(dead_code)]
pub fn codex_approval_reply(id: &Value, decision: &str) -> Result<String, String> {
    let mapped = match decision.trim().to_ascii_lowercase().as_str() {
        "allowonce"
        | "allow_once"
        | "accept"
        | "allowriskycommandsforsession"
        | "allow_risky_commands_for_session" => "accept",
        "allowforsession" | "allow_for_session" | "alwaysallow" | "always_allow"
        | "acceptforsession" | "accept_for_session" => "acceptForSession",
        "deny" | "decline" => "decline",
        "denyandstop" | "deny_and_stop" | "cancel" => "cancel",
        other => {
            return Err(format!("unsupported codex approval decision `{other}`"));
        }
    };
    codex_rpc_result_reply(id, json!({ "decision": mapped }))
}

/// Serializes a `codex app-server` `item/tool/requestUserInput` reply preserving
/// exact request `id` type.
#[allow(dead_code)]
pub fn codex_user_input_reply(id: &Value, answers: Value) -> Result<String, String> {
    codex_rpc_result_reply(id, json!({ "answers": answers }))
}

/// Serializes a `codex app-server` `mcpServer/elicitation/request` reply
/// preserving exact request `id` type.
#[allow(dead_code)]
pub fn codex_elicitation_reply(
    id: &Value,
    action: &str,
    content: Option<Value>,
    meta: Option<Value>,
) -> Result<String, String> {
    let mapped = match action.trim().to_ascii_lowercase().as_str() {
        "accept" => "accept",
        "decline" => "decline",
        "cancel" => "cancel",
        other => {
            return Err(format!("unsupported codex elicitation action `{other}`"));
        }
    };
    codex_rpc_result_reply(
        id,
        json!({
            "action": mapped,
            "content": content.unwrap_or(Value::Null),
            "_meta": meta.unwrap_or(Value::Null),
        }),
    )
}

/// Normalized result of parsing one NDJSON line from `codex app-server`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedCodexLine {
    pub thread_id: Option<String>,
    pub turn_id: Option<String>,
    pub turn_settled: bool,
    pub pending_server_request: Option<(String, Value)>,
    pub events: Vec<TransportEvent>,
}

fn has_non_null_error(value: &Value) -> bool {
    value.get("error").is_some_and(|err| !err.is_null())
}

fn json_u64_id(value: &Value) -> Option<u64> {
    value.get("id").and_then(|id| {
        id.as_u64()
            .or_else(|| id.as_str().and_then(|text| text.trim().parse().ok()))
    })
}

fn extract_raw_rpc_id(value: &Value) -> Option<(String, Value)> {
    let id = value.get("id")?;
    match id {
        Value::Number(num) => Some((num.to_string(), Value::Number(num.clone()))),
        Value::String(text) if !text.trim().is_empty() => {
            Some((text.clone(), Value::String(text.clone())))
        }
        _ => None,
    }
}

fn first_non_empty_str(value: &Value, pointers: &[&str]) -> Option<String> {
    pointers
        .iter()
        .filter_map(|ptr| value.pointer(ptr).and_then(Value::as_str))
        .map(str::trim)
        .find(|s| !s.is_empty())
        .map(str::to_string)
}

fn extract_thread_id(value: &Value) -> Option<String> {
    first_non_empty_str(
        value,
        &[
            "/result/thread/id",
            "/result/threadId",
            "/result/thread_id",
            "/params/thread/id",
            "/params/threadId",
            "/params/thread_id",
            "/params/turn/threadId",
        ],
    )
}

fn extract_turn_id(value: &Value) -> Option<String> {
    first_non_empty_str(
        value,
        &[
            "/result/turn/id",
            "/result/turnId",
            "/result/turn_id",
            "/params/turn/id",
            "/params/turnId",
            "/params/turn_id",
        ],
    )
}

fn rpc_error_text(value: &Value) -> String {
    value
        .get("error")
        .filter(|err| !err.is_null())
        .and_then(|err| {
            err.get("message")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    err.as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
                .or_else(|| Some(err.to_string()))
        })
        .unwrap_or_else(|| "no detail was reported".to_string())
}

fn extract_non_null_error_detail(value: &Value, pointers: &[&str]) -> Option<String> {
    for ptr in pointers {
        let Some(node) = value.pointer(ptr) else {
            continue;
        };
        if node.is_null() {
            continue;
        }
        if let Some(msg) = node
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| node.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(msg.to_string());
        }
        return Some(node.to_string());
    }
    None
}

fn is_reverse_server_activity_method(method: &str) -> bool {
    matches!(
        method,
        "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "execCommandApproval"
            | "applyPatchApproval"
            | "item/tool/requestUserInput"
            | "mcpServer/elicitation/request"
    )
}

/// Parses one NDJSON line emitted by `codex app-server`.
///
/// Accepts JSON-RPC 2.0 frames with or without `"jsonrpc": "2.0"`.
pub fn parse_codex_line(
    line: &str,
    pending_turn_start_id: Option<u64>,
    pending_steer_id: Option<u64>,
) -> ParsedCodexLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ParsedCodexLine::default();
    }

    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return ParsedCodexLine {
            events: vec![TransportEvent::Notice(bounded_notice(&format!(
                "codex app-server wrote a non-JSON line (schema=non-json): {trimmed}"
            )))],
            ..ParsedCodexLine::default()
        };
    };

    let thread_id = extract_thread_id(&value);
    let method = value.get("method").and_then(Value::as_str);

    // 1. Client-initiated RPC response (`method` omitted, `result` or non-null `error` present).
    if method.is_none() && (value.get("result").is_some() || has_non_null_error(&value)) {
        let id = json_u64_id(&value);
        if pending_turn_start_id.is_some() && id == pending_turn_start_id {
            if has_non_null_error(&value) {
                return ParsedCodexLine {
                    thread_id,
                    turn_settled: true,
                    events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                        "codex app-server turn/start failed: {}",
                        rpc_error_text(&value)
                    )))],
                    ..ParsedCodexLine::default()
                };
            }
            return ParsedCodexLine {
                thread_id,
                turn_id: extract_turn_id(&value),
                ..ParsedCodexLine::default()
            };
        }
        if pending_steer_id.is_some() && id == pending_steer_id {
            if has_non_null_error(&value) {
                return ParsedCodexLine {
                    thread_id,
                    events: vec![TransportEvent::Notice(bounded_notice(&format!(
                        "codex app-server turn/steer failed: {}",
                        rpc_error_text(&value)
                    )))],
                    ..ParsedCodexLine::default()
                };
            }
            return ParsedCodexLine {
                thread_id,
                turn_id: extract_turn_id(&value),
                ..ParsedCodexLine::default()
            };
        }
        return ParsedCodexLine {
            thread_id,
            ..ParsedCodexLine::default()
        };
    }

    // 2. Server-initiated reverse JSON-RPC request (`method` + non-null `id`).
    if let Some(method_name) = method {
        if let Some((id_key, raw_id)) = extract_raw_rpc_id(&value) {
            let events = if is_reverse_server_activity_method(method_name) {
                vec![TransportEvent::Activity(trimmed.to_string())]
            } else {
                vec![TransportEvent::UnhandledRequest { id: id_key.clone() }]
            };
            return ParsedCodexLine {
                thread_id,
                pending_server_request: Some((id_key, raw_id)),
                events,
                ..ParsedCodexLine::default()
            };
        }

        // 3. Server notification (`method` without `id`).
        return match method_name {
            "item/agentMessage/delta" => {
                let text = value
                    .pointer("/params/delta")
                    .and_then(Value::as_str)
                    .or_else(|| value.pointer("/params/delta/text").and_then(Value::as_str))
                    .or_else(|| value.pointer("/params/text").and_then(Value::as_str))
                    .or_else(|| value.pointer("/params/content/text").and_then(Value::as_str))
                    .unwrap_or("");
                let events = if text.is_empty() {
                    Vec::new()
                } else {
                    vec![TransportEvent::Text(text.to_string())]
                };
                ParsedCodexLine {
                    thread_id,
                    events,
                    ..ParsedCodexLine::default()
                }
            }
            "item/reasoning/textDelta"
            | "item/reasoning/summaryTextDelta"
            | "item/started"
            | "item/completed"
            | "item/commandExecution/outputDelta"
            | "item/fileChange/outputDelta"
            | "thread/tokenUsage/updated"
            | "thread/compacted"
            | "item/plan/delta"
            | "turn/plan/updated"
            | "turn/diff/updated"
            | "item/mcpToolCall/progress" => ParsedCodexLine {
                thread_id,
                events: vec![TransportEvent::Activity(trimmed.to_string())],
                ..ParsedCodexLine::default()
            },
            "turn/started" => ParsedCodexLine {
                thread_id,
                turn_id: extract_turn_id(&value),
                ..ParsedCodexLine::default()
            },
            "turn/completed" => {
                let status = first_non_empty_str(
                    &value,
                    &["/params/turn/status", "/params/status"],
                )
                .unwrap_or_default();
                let error_detail = extract_non_null_error_detail(
                    &value,
                    &[
                        "/params/turn/error",
                        "/params/error",
                        "/error",
                    ],
                );
                let is_failure = status.eq_ignore_ascii_case("failed")
                    || status.eq_ignore_ascii_case("error")
                    || error_detail.is_some();
                let events = if is_failure {
                    let reason = error_detail.unwrap_or_else(|| {
                        format!("codex app-server ended the turn with status {status}")
                    });
                    vec![TransportEvent::TurnFailed(bounded_notice(&reason))]
                } else {
                    vec![TransportEvent::TurnEnded]
                };
                ParsedCodexLine {
                    thread_id,
                    turn_settled: true,
                    events,
                    ..ParsedCodexLine::default()
                }
            }
            "error" => {
                let detail = extract_non_null_error_detail(
                    &value,
                    &["/params/error", "/params/message", "/error", "/message"],
                )
                .unwrap_or_else(|| "no detail was reported".to_string());
                ParsedCodexLine {
                    thread_id,
                    turn_settled: true,
                    events: vec![TransportEvent::TurnFailed(bounded_notice(&format!(
                        "codex app-server error: {detail}"
                    )))],
                    ..ParsedCodexLine::default()
                }
            }
            "warning" => {
                let detail = first_non_empty_str(
                    &value,
                    &["/params/message", "/params/warning", "/message"],
                )
                .unwrap_or_else(|| "codex app-server emitted a warning".to_string());
                ParsedCodexLine {
                    thread_id,
                    events: vec![TransportEvent::Notice(bounded_notice(&format!(
                        "codex app-server warning: {detail}"
                    )))],
                    ..ParsedCodexLine::default()
                }
            }
            "thread/name/updated" => {
                let events = first_non_empty_str(
                    &value,
                    &[
                        "/params/threadName",
                        "/params/thread_name",
                        "/params/name",
                        "/params/title",
                        "/params/thread/name",
                        "/params/thread/title",
                    ],
                )
                .map(|title| vec![TransportEvent::TitleUpdated(title)])
                .unwrap_or_default();
                ParsedCodexLine {
                    thread_id,
                    events,
                    ..ParsedCodexLine::default()
                }
            }
            "thread/started"
            | "thread/status/changed"
            | "account/rateLimits/updated"
            | "account/updated"
            | "model/rerouted"
            | "item/reasoning/summaryPartAdded"
            | "serverRequest/resolved" => ParsedCodexLine {
                thread_id,
                ..ParsedCodexLine::default()
            },
            other => ParsedCodexLine {
                thread_id,
                events: vec![TransportEvent::Notice(bounded_notice(&format!(
                    "codex app-server sent an unknown notification `{other}` (schema={})",
                    frame_schema(&value)
                )))],
                ..ParsedCodexLine::default()
            },
        };
    }

    // 4. Unknown JSON object.
    ParsedCodexLine {
        thread_id,
        events: vec![TransportEvent::Notice(bounded_notice(&format!(
            "codex app-server sent an unknown frame (schema={})",
            frame_schema(&value)
        )))],
        ..ParsedCodexLine::default()
    }
}

fn normalize_reply_frame_id(
    frame: &str,
    pending_ids: &Arc<Mutex<HashMap<String, Value>>>,
) -> String {
    let trimmed = frame.trim();
    let Ok(mut value) = serde_json::from_str::<Value>(trimmed) else {
        return trimmed.to_string();
    };
    let Some(obj) = value.as_object_mut() else {
        return trimmed.to_string();
    };
    let is_response =
        obj.get("method").is_none() && (obj.contains_key("result") || obj.contains_key("error"));
    if !is_response {
        return if trimmed.contains(['\n', '\r']) {
            serde_json::to_string(&value).unwrap_or_else(|_| trimmed.to_string())
        } else {
            trimmed.to_string()
        };
    }

    let id_key = obj.get("id").and_then(|id| match id {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
        _ => None,
    });
    let restored = id_key.and_then(|key| {
        pending_ids
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&key))
    });
    if let Some(exact_id) = restored {
        let needs_rewrite = obj.get("id") != Some(&exact_id);
        obj.insert("id".to_string(), exact_id);
        if needs_rewrite || trimmed.contains(['\n', '\r']) {
            return serde_json::to_string(&value).unwrap_or_else(|_| trimmed.to_string());
        }
    } else if trimmed.contains(['\n', '\r']) {
        return serde_json::to_string(&value).unwrap_or_else(|_| trimmed.to_string());
    }

    trimmed.to_string()
}

/// Persistent bidirectional `codex app-server` transport adapter.
pub struct CodexAppServerSession {
    controls: PersistentControls,
    program: Option<PathBuf>,
    probe: Box<dyn DriverProbe>,
    last_probe: Option<CodexAppServerProbeResult>,
    child: Option<HiddenChild>,
    stdin: Option<Box<dyn Write + Send>>,
    reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
    stderr_tail: Arc<Mutex<String>>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    responses: Arc<Mutex<VecDeque<Value>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    active_turn_id: Arc<Mutex<Option<String>>>,
    pending_turn_start_id: Arc<Mutex<Option<u64>>>,
    pending_steer_id: Arc<Mutex<Option<u64>>>,
    pending_server_request_ids: Arc<Mutex<HashMap<String, Value>>>,
    eof: Arc<AtomicBool>,
    stopping: bool,
    spawns: u32,
    next_id: u64,
}

impl CodexAppServerSession {
    pub fn new(controls: PersistentControls) -> Self {
        Self::with_probe(controls, None, Box::new(SystemDriverProbe))
    }

    /// `program` is injectable so capability probing, binary resolution, and
    /// lifecycle error paths can be verified without starting a real binary.
    pub fn with_program(controls: PersistentControls, program: Option<PathBuf>) -> Self {
        Self::with_probe(controls, program, Box::new(SystemDriverProbe))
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
            last_probe: None,
            child: None,
            stdin: None,
            reader: None,
            stderr_reader: None,
            stderr_tail: Arc::new(Mutex::new(String::new())),
            events: Arc::new(Mutex::new(VecDeque::new())),
            responses: Arc::new(Mutex::new(VecDeque::new())),
            ready: Arc::new(Condvar::new()),
            resume: Arc::new(Mutex::new(None)),
            active_turn_id: Arc::new(Mutex::new(None)),
            pending_turn_start_id: Arc::new(Mutex::new(None)),
            pending_steer_id: Arc::new(Mutex::new(None)),
            pending_server_request_ids: Arc::new(Mutex::new(HashMap::new())),
            eof: Arc::new(AtomicBool::new(false)),
            stopping: false,
            spawns: 0,
            next_id: 1,
        }
    }

    pub fn last_probe(&self) -> Option<&CodexAppServerProbeResult> {
        self.last_probe.as_ref()
    }

    pub fn probe_capabilities(&mut self) -> CodexAppServerProbeResult {
        let program = self
            .program
            .clone()
            .or_else(resolve_codex_bin)
            .unwrap_or_else(|| PathBuf::from("codex"));
        let result = probe_codex_app_server(&program, self.probe.as_ref());
        self.last_probe = Some(result.clone());
        result
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn provider_thread_id(&self) -> Option<String> {
        self.resume.lock().ok().and_then(|handle| handle.clone())
    }

    fn clear_turn_state(&self) {
        if let Ok(mut turn) = self.active_turn_id.lock() {
            *turn = None;
        }
        if let Ok(mut pending) = self.pending_turn_start_id.lock() {
            *pending = None;
        }
        if let Ok(mut steer) = self.pending_steer_id.lock() {
            *steer = None;
        }
        if let Ok(mut reqs) = self.pending_server_request_ids.lock() {
            reqs.clear();
        }
        self.ready.notify_all();
    }

    fn stop_process(&mut self) {
        self.stopping = true;
        self.stdin = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
        }
        self.clear_turn_state();
    }

    fn fail_start(&mut self, reason: String) -> Result<(), String> {
        self.stop_process();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        if let Some(stderr_reader) = self.stderr_reader.take() {
            let _ = stderr_reader.join();
        }
        if let Ok(mut handle) = self.resume.lock() {
            *handle = None;
        }
        let tail = self
            .stderr_tail
            .lock()
            .map(|t| t.clone())
            .unwrap_or_default();
        let detail = tail_detail(&tail);
        if detail.is_empty() {
            Err(reason)
        } else {
            Err(format!("{reason}{detail}"))
        }
    }

    fn write_raw(&mut self, frame: &str) -> Result<(), String> {
        let Some(stdin) = self.stdin.as_mut() else {
            return Err("the codex app-server session has no open input".to_string());
        };
        stdin.write_all(frame.as_bytes()).map_err(|error| {
            format!("could not write frame to codex app-server: {error}")
        })?;
        stdin.write_all(b"\n").map_err(|error| {
            format!("could not write newline to codex app-server: {error}")
        })?;
        stdin
            .flush()
            .map_err(|error| format!("could not flush codex app-server input: {error}"))
    }

    fn wait_response(&self, id: u64) -> Result<Value, String> {
        let deadline = Instant::now() + CODEX_APP_SERVER_HANDSHAKE_TIMEOUT;
        let mut queue = self
            .responses
            .lock()
            .map_err(|_| "codex app-server response queue lock was poisoned".to_string())?;
        loop {
            if let Some(index) = queue.iter().position(|value| json_u64_id(value) == Some(id)) {
                return Ok(queue.remove(index).expect("matched response is present"));
            }
            if self.eof.load(Ordering::SeqCst) {
                return Err("codex app-server ended before answering handshake".to_string());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(format!(
                    "codex app-server did not answer within {} ms",
                    CODEX_APP_SERVER_HANDSHAKE_TIMEOUT.as_millis()
                ));
            }
            let (next, _) = self
                .ready
                .wait_timeout(queue, deadline - now)
                .map_err(|_| "codex app-server response queue lock was poisoned".to_string())?;
            queue = next;
        }
    }

    fn open_session(&mut self, spec: &TransportSpec) -> Result<(), String> {
        let init_id = self.alloc_id();
        self.write_raw(&codex_initialize_line(init_id))?;
        let initialized = self.wait_response(init_id)?;
        if has_non_null_error(&initialized) {
            return Err(format!(
                "codex app-server refused initialize: {}",
                rpc_error_text(&initialized)
            ));
        }

        self.write_raw(&codex_initialized_notification_line())?;

        let cwd_opt = spec
            .working_directory
            .as_deref()
            .map(str::trim)
            .filter(|dir| !dir.is_empty());
        let resume_id = spec
            .resume_handle
            .as_deref()
            .map(str::trim)
            .filter(|handle| !handle.is_empty());

        let open_id = self.alloc_id();
        let open_frame = if let Some(handle) = resume_id {
            codex_thread_resume_line(open_id, handle, cwd_opt, &self.controls)
        } else {
            codex_thread_start_line(open_id, cwd_opt.unwrap_or("."), &self.controls)
        };
        self.write_raw(&open_frame)?;
        let opened = self.wait_response(open_id)?;
        if has_non_null_error(&opened) {
            return Err(format!(
                "codex app-server refused to open thread: {}",
                rpc_error_text(&opened)
            ));
        }

        let thread_id = extract_thread_id(&opened)
            .or_else(|| resume_id.map(str::to_string))
            .ok_or_else(|| "codex app-server did not return a thread id".to_string())?;

        if let Ok(mut handle) = self.resume.lock() {
            *handle = Some(thread_id);
        }
        Ok(())
    }

    fn prepare_for_spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if !spec.driver.trim().eq_ignore_ascii_case("codex") {
            return Err(format!(
                "{} does not speak the codex app-server wire",
                spec.driver
            ));
        }
        if let Some(reader) = self.reader.take() {
            if reader.is_finished() {
                // Previous reader finished; reaped below.
            } else if self.stopping {
                let _ = reader.join();
            } else {
                self.reader = Some(reader);
                return Err("the codex app-server session already has a running process".to_string());
            }
        }
        if let Some(stderr_reader) = self.stderr_reader.take() {
            let _ = stderr_reader.join();
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
        self.stdin = None;
        Ok(())
    }

    fn start_with_streams(
        &mut self,
        spec: &TransportSpec,
        stdin: Box<dyn Write + Send>,
        stdout: Box<dyn Read + Send>,
        stderr: Option<Box<dyn Read + Send>>,
    ) -> Result<(), String> {
        self.stdin = Some(stdin);
        if let Ok(mut queue) = self.events.lock() {
            queue.clear();
        }
        if let Ok(mut responses) = self.responses.lock() {
            responses.clear();
        }
        if let Ok(mut tail) = self.stderr_tail.lock() {
            tail.clear();
        }
        if let Ok(mut handle) = self.resume.lock() {
            *handle = None;
        }
        self.clear_turn_state();
        self.eof.store(false, Ordering::SeqCst);
        self.stopping = false;
        self.next_id = 1;

        let events = Arc::clone(&self.events);
        let responses = Arc::clone(&self.responses);
        let ready = Arc::clone(&self.ready);
        let resume = Arc::clone(&self.resume);
        let active_turn_id = Arc::clone(&self.active_turn_id);
        let pending_turn_start_id = Arc::clone(&self.pending_turn_start_id);
        let pending_steer_id = Arc::clone(&self.pending_steer_id);
        let pending_server_request_ids = Arc::clone(&self.pending_server_request_ids);
        let eof = Arc::clone(&self.eof);

        self.reader = Some(std::thread::spawn(move || {
            read_codex_stdout(
                stdout,
                events,
                responses,
                ready,
                resume,
                active_turn_id,
                pending_turn_start_id,
                pending_steer_id,
                pending_server_request_ids,
                eof,
            );
        }));

        let tail = Arc::clone(&self.stderr_tail);
        self.stderr_reader = stderr.map(|mut pipe| {
            std::thread::spawn(move || read_tail(&mut pipe, tail))
        });

        if let Err(reason) = self.open_session(spec) {
            return self.fail_start(reason);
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
        self.prepare_for_spawn(spec)?;
        self.start_with_streams(spec, stdin, stdout, stderr)
    }
}

impl fmt::Debug for CodexAppServerSession {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("CodexAppServerSession")
            .field("controls", &self.controls)
            .field("program", &self.program)
            .field("last_probe", &self.last_probe)
            .field("spawns", &self.spawns)
            .finish()
    }
}

impl SessionTransport for CodexAppServerSession {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        self.prepare_for_spawn(spec)?;

        let program = match self.program.clone() {
            Some(program) => program,
            None => resolve_codex_app_server_program()?,
        };
        let cwd = spec
            .working_directory
            .as_deref()
            .map(str::trim)
            .filter(|dir| !dir.is_empty())
            .map(Path::new);
        let mut child = spawn_streaming_with_owned_env(
            &program,
            &CODEX_APP_SERVER_SPAWN_ARGS,
            cwd,
            &spec.extra_env,
        )
        .map_err(|error| {
            format!(
                "could not start codex app-server with {}: {error}",
                program.display()
            )
        })?;

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err("codex app-server started without a readable stdout".to_string());
        };
        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill();
            return Err("codex app-server started without a writable stdin".to_string());
        };
        let stderr = child.stderr.take();
        self.child = Some(child);

        self.start_with_streams(spec, stdin, stdout, stderr)
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        if self.stopping || self.eof.load(Ordering::SeqCst) {
            return Err("codex app-server session ended before the turn was written".to_string());
        }
        if self.stdin.is_none() {
            return Err("codex app-server session has no open input".to_string());
        }
        let thread_id = self
            .provider_thread_id()
            .ok_or_else(|| "codex app-server session has no active thread id".to_string())?;

        let active_turn = self
            .active_turn_id
            .lock()
            .ok()
            .and_then(|guard| guard.clone());

        let req_id = self.alloc_id();
        if let Some(expected_turn_id) = active_turn {
            if let Ok(mut pending) = self.pending_steer_id.lock() {
                *pending = Some(req_id);
            }
            let frame = codex_turn_steer_line(req_id, &thread_id, &expected_turn_id, prompt);
            if let Err(err) = self.write_raw(&frame) {
                if let Ok(mut pending) = self.pending_steer_id.lock() {
                    if *pending == Some(req_id) {
                        *pending = None;
                    }
                }
                return Err(err);
            }
        } else {
            if let Ok(mut pending) = self.pending_turn_start_id.lock() {
                *pending = Some(req_id);
            }
            let frame = codex_turn_start_line(req_id, &thread_id, &self.controls, prompt);
            if let Err(err) = self.write_raw(&frame) {
                if let Ok(mut pending) = self.pending_turn_start_id.lock() {
                    if *pending == Some(req_id) {
                        *pending = None;
                    }
                }
                return Err(err);
            }
        }
        Ok(())
    }

    fn write_frame(&mut self, frame: &str) -> Result<(), String> {
        if self.stopping || self.eof.load(Ordering::SeqCst) {
            return Err("codex app-server session ended before the frame was written".to_string());
        }
        let trimmed = frame.trim();
        if trimmed.is_empty() {
            return Err("cannot write an empty frame to codex app-server".to_string());
        }
        let normalized = normalize_reply_frame_id(trimmed, &self.pending_server_request_ids);
        if normalized.contains(['\n', '\r']) {
            return Err("codex app-server frames must be single-line NDJSON".to_string());
        }
        self.write_raw(&normalized)
    }

    fn interrupt(&mut self) -> Result<(), String> {
        if self.stopping || self.eof.load(Ordering::SeqCst) || self.stdin.is_none() {
            return Ok(());
        }

        let turn_id = {
            let deadline = Instant::now() + CODEX_INTERRUPT_WAIT_TIMEOUT;
            let mut guard = self
                .active_turn_id
                .lock()
                .map_err(|_| "codex session turn state lock was poisoned".to_string())?;
            loop {
                if let Some(tid) = guard.take() {
                    break Some(tid);
                }
                let waiting_for_start = self
                    .pending_turn_start_id
                    .lock()
                    .ok()
                    .and_then(|id| *id)
                    .is_some();
                if !waiting_for_start || self.eof.load(Ordering::SeqCst) {
                    break None;
                }
                let now = Instant::now();
                if now >= deadline {
                    break None;
                }
                let (next, _) = self
                    .ready
                    .wait_timeout(guard, deadline - now)
                    .map_err(|_| "codex session turn state lock was poisoned".to_string())?;
                guard = next;
            }
        };

        if let Ok(mut pending) = self.pending_turn_start_id.lock() {
            *pending = None;
        }
        if let Ok(mut steer) = self.pending_steer_id.lock() {
            *steer = None;
        }

        if let (Some(thread_id), Some(turn_id)) = (self.provider_thread_id(), turn_id) {
            let req_id = self.alloc_id();
            self.write_raw(&codex_turn_interrupt_line(req_id, &thread_id, &turn_id))?;
        }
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
        self.provider_thread_id()
    }

    fn drain(&mut self) -> Vec<TransportEvent> {
        let mut events: Vec<TransportEvent> = self
            .events
            .lock()
            .map(|mut queue| queue.drain(..).collect())
            .unwrap_or_default();

        let reader_finished = self
            .reader
            .as_ref()
            .map(JoinHandle::is_finished)
            .unwrap_or(false);
        if reader_finished && !self.stopping && self.eof.load(Ordering::SeqCst) {
            if let Some(reader) = self.reader.take() {
                let _ = reader.join();
            }
            if let Some(stderr_reader) = self.stderr_reader.take() {
                let _ = stderr_reader.join();
            }
            if let Some(mut child) = self.child.take() {
                let code = child.wait().ok();
                let tail = self
                    .stderr_tail
                    .lock()
                    .map(|t| t.clone())
                    .unwrap_or_default();
                let error = match code {
                    Some(0) => None,
                    Some(other) => {
                        Some(format!("codex app-server exited with code {other}{}", tail_detail(&tail)))
                    }
                    None => None,
                };
                events.push(TransportEvent::Exit { code, error });
            }
            self.stdin = None;
        }
        events
    }

    fn is_alive(&self) -> bool {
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
        self.controls = next.clone();
        true
    }
}

impl Drop for CodexAppServerSession {
    fn drop(&mut self) {
        self.stdin = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn read_codex_stdout(
    stdout: Box<dyn Read + Send>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    responses: Arc<Mutex<VecDeque<Value>>>,
    ready: Arc<Condvar>,
    resume: Arc<Mutex<Option<String>>>,
    active_turn_id: Arc<Mutex<Option<String>>>,
    pending_turn_start_id: Arc<Mutex<Option<u64>>>,
    pending_steer_id: Arc<Mutex<Option<u64>>>,
    pending_server_request_ids: Arc<Mutex<HashMap<String, Value>>>,
    eof: Arc<AtomicBool>,
) {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf);
                let current_start = pending_turn_start_id.lock().ok().and_then(|id| *id);
                let current_steer = pending_steer_id.lock().ok().and_then(|id| *id);
                let parsed = parse_codex_line(&line, current_start, current_steer);

                if let Some(thread_id) = parsed.thread_id {
                    if let Ok(mut handle) = resume.lock() {
                        *handle = Some(thread_id);
                    }
                }

                if let Some((key, raw_id)) = parsed.pending_server_request {
                    if let Ok(mut map) = pending_server_request_ids.lock() {
                        if map.len() >= MAX_PENDING_SERVER_REQUEST_IDS {
                            map.clear();
                        }
                        map.insert(key, raw_id);
                    }
                }

                let mut state_notified = false;
                if parsed.turn_settled {
                    if let Ok(mut turn) = active_turn_id.lock() {
                        *turn = None;
                    }
                    if let Ok(mut pending) = pending_turn_start_id.lock() {
                        *pending = None;
                    }
                    if let Ok(mut steer) = pending_steer_id.lock() {
                        *steer = None;
                    }
                    state_notified = true;
                } else if let Some(turn_id) = parsed.turn_id {
                    if let Ok(mut turn) = active_turn_id.lock() {
                        *turn = Some(turn_id);
                    }
                    state_notified = true;
                }

                if let Ok(value) = serde_json::from_str::<Value>(line.trim()) {
                    if value.get("method").is_none()
                        && (value.get("result").is_some() || has_non_null_error(&value))
                    {
                        let resp_id = json_u64_id(&value);
                        if current_start.is_some() && resp_id == current_start {
                            if let Ok(mut pending) = pending_turn_start_id.lock() {
                                if *pending == current_start {
                                    *pending = None;
                                }
                            }
                        }
                        if current_steer.is_some() && resp_id == current_steer {
                            if let Ok(mut steer) = pending_steer_id.lock() {
                                if *steer == current_steer {
                                    *steer = None;
                                }
                            }
                        }
                        if let Ok(mut queue) = responses.lock() {
                            if queue.len() >= MAX_BUFFERED_RPC_RESPONSES {
                                queue.pop_front();
                            }
                            queue.push_back(value);
                        }
                        state_notified = true;
                    }
                }

                if state_notified {
                    ready.notify_all();
                }

                if !parsed.events.is_empty() {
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
    use std::sync::{Arc, Mutex};
    use crate::chat::runtime::MAX_NOTICE_CHARS;
    use crate::chat::session::SessionMode;

    #[derive(Debug, Clone)]
    struct FakeProbe {
        raw: Result<String, String>,
        recorded_args: Arc<Mutex<Vec<Vec<&'static str>>>>,
    }

    impl FakeProbe {
        fn new(raw: Result<&str, &str>) -> Self {
            Self {
                raw: raw.map(str::to_string).map_err(str::to_string),
                recorded_args: Arc::new(Mutex::new(Vec::new())),
            }
        }
    }

    impl DriverProbe for FakeProbe {
        fn probe(
            &self,
            driver: &str,
            _program: &Path,
            evidence: &DriverVersion,
        ) -> Result<String, String> {
            assert_eq!(driver, "codex");
            self.recorded_args
                .lock()
                .unwrap()
                .push(evidence.probe_args.clone());
            self.raw.clone()
        }
    }

    #[derive(Default)]
    struct PipeBuffer {
        bytes: VecDeque<u8>,
        closed: bool,
    }

    struct PipeHandle;

    impl PipeHandle {
        fn pair() -> (PipeReader, PipeWriter) {
            let shared = Arc::new((Mutex::new(PipeBuffer::default()), Condvar::new()));
            (
                PipeReader {
                    inner: Arc::clone(&shared),
                },
                PipeWriter { inner: shared },
            )
        }
    }

    struct PipeReader {
        inner: Arc<(Mutex<PipeBuffer>, Condvar)>,
    }

    impl Read for PipeReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let (lock, cvar) = &*self.inner;
            let mut guard = lock.lock().unwrap();
            while guard.bytes.is_empty() && !guard.closed {
                guard = cvar.wait(guard).unwrap();
            }
            if guard.bytes.is_empty() {
                return Ok(0);
            }
            let count = buf.len().min(guard.bytes.len());
            for slot in buf.iter_mut().take(count) {
                *slot = guard.bytes.pop_front().unwrap();
            }
            Ok(count)
        }
    }

    struct PipeWriter {
        inner: Arc<(Mutex<PipeBuffer>, Condvar)>,
    }

    impl PipeWriter {
        fn write_line(&self, line: &str) {
            let (lock, cvar) = &*self.inner;
            let mut guard = lock.lock().unwrap();
            guard.bytes.extend(line.as_bytes());
            guard.bytes.push_back(b'\n');
            cvar.notify_all();
        }
    }

    impl Write for PipeWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let (lock, cvar) = &*self.inner;
            let mut guard = lock.lock().unwrap();
            if guard.closed {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
            }
            guard.bytes.extend(buf);
            cvar.notify_all();
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Drop for PipeWriter {
        fn drop(&mut self) {
            let (lock, cvar) = &*self.inner;
            if let Ok(mut guard) = lock.lock() {
                guard.closed = true;
                cvar.notify_all();
            }
        }
    }

    fn codex_spec() -> TransportSpec {
        TransportSpec {
            session_id: "thread-codex-1:1".to_string(),
            driver: "codex".to_string(),
            working_directory: Some("C:\\repo\\project".to_string()),
            mode: SessionMode::Persistent,
            recipe_revision: None,
            resume_handle: None,
            extra_env: Vec::new(),
        }
    }

    fn controls(
        model: Option<&str>,
        effort: Option<&str>,
        permission_mode: Option<&str>,
    ) -> PersistentControls {
        PersistentControls {
            model: model.map(str::to_string),
            effort: effort.map(str::to_string),
            permission_mode: permission_mode.map(str::to_string),
            orchestrator: None,
        }
    }

    #[test]
    fn help_with_only_transport_and_schema_tooling_fails_closed_with_gap() {
        let help = "\
Run the Codex app-server (experimental)
Usage: codex app-server [OPTIONS] [COMMAND]

Commands:
  generate-ts           Generate TypeScript bindings for the schema
  generate-json-schema  Generate JSON schema for protocol messages

Options:
  --listen <LISTEN_URL>  Transport URL [default: stdio://]
  -h, --help             Print help
";
        assert_eq!(
            probe_codex_app_server_help(help),
            CodexAppServerProbeResult::UnsupportedGap {
                detail: CODEX_APP_SERVER_GAP.to_string(),
            }
        );

        let prose_only = "\
codex-cli 0.163.0 app-server --listen stdio:// JSON-RPC
Note: user turn frames and turn/interrupt notifications are listed in schema tooling.
";
        assert_eq!(
            probe_codex_app_server_help(prose_only),
            CodexAppServerProbeResult::UnsupportedGap {
                detail: CODEX_APP_SERVER_GAP.to_string(),
            }
        );

        assert_eq!(
            probe_codex_app_server_help(""),
            CodexAppServerProbeResult::UnsupportedGap {
                detail: CODEX_APP_SERVER_GAP.to_string(),
            }
        );
    }

    #[test]
    fn explicit_turn_method_without_stdio_transport_still_fails_closed() {
        let missing_transport = r#"{"schemaVersion":"1.0.0","method":"turn/start"}"#;
        assert_eq!(
            probe_codex_app_server_help(missing_transport),
            CodexAppServerProbeResult::UnsupportedGap {
                detail: CODEX_APP_SERVER_GAP.to_string(),
            }
        );
    }

    #[test]
    fn verified_when_explicit_stdio_transport_and_turn_frames_are_present() {
        let schema = r#"{
            "schemaVersion": "0.180.0",
            "transport": "stdio://",
            "jsonrpc": "2.0",
            "definitions": {
                "TurnStartRequest": {
                    "properties": {
                        "method": { "const": "turn/start" }
                    }
                }
            }
        }"#;
        assert_eq!(
            probe_codex_app_server_help(schema),
            CodexAppServerProbeResult::Verified {
                schema_version: Some("0.180.0".to_string()),
                turn_method: "turn/start".to_string(),
            }
        );

        let help_text = "\
codex-cli 0.181.0
Usage: codex app-server --listen stdio://
JSON-RPC Requests:
  turn/start    Submit a user turn
";
        assert_eq!(
            probe_codex_app_server_help(help_text),
            CodexAppServerProbeResult::Verified {
                schema_version: Some("0.181.0".to_string()),
                turn_method: "turn/start".to_string(),
            }
        );
    }

    #[test]
    fn probe_codex_app_server_runs_app_server_help_and_falls_back_on_error() {
        let failing_probe = FakeProbe::new(Err("binary missing"));
        let args_log = Arc::clone(&failing_probe.recorded_args);
        let result = probe_codex_app_server(Path::new("codex"), &failing_probe);
        assert_eq!(
            result,
            CodexAppServerProbeResult::UnsupportedGap {
                detail: CODEX_APP_SERVER_GAP.to_string(),
            }
        );
        assert_eq!(
            *args_log.lock().unwrap(),
            vec![vec!["app-server", "--help"]]
        );

        let verified_probe = FakeProbe::new(Ok(
            "codex app-server --listen stdio:// JSON-RPC\nMethods:\n  turn/start\n",
        ));
        let verified = probe_codex_app_server(Path::new("codex"), &verified_probe);
        assert_eq!(
            verified,
            CodexAppServerProbeResult::Verified {
                schema_version: None,
                turn_method: "turn/start".to_string(),
            }
        );
    }

    #[test]
    fn initialize_and_initialized_framing_matches_contract() {
        let init_line = codex_initialize_line(1);
        let init_val: Value = serde_json::from_str(&init_line).expect("valid initialize JSON");
        assert_eq!(init_val["jsonrpc"], "2.0");
        assert_eq!(init_val["id"], 1);
        assert_eq!(init_val["method"], "initialize");
        assert_eq!(init_val["params"]["clientInfo"]["name"], "kite_desktop");
        assert_eq!(init_val["params"]["clientInfo"]["title"], "Kite");
        assert_eq!(
            init_val["params"]["clientInfo"]["version"],
            env!("CARGO_PKG_VERSION")
        );
        assert_eq!(
            init_val["params"]["capabilities"]["experimentalApi"],
            json!(true)
        );

        let notif_line = codex_initialized_notification_line();
        let notif_val: Value =
            serde_json::from_str(&notif_line).expect("valid initialized JSON");
        assert_eq!(notif_val["jsonrpc"], "2.0");
        assert_eq!(notif_val["method"], "initialized");
        assert!(notif_val.get("id").is_none());
        assert!(notif_val.get("params").is_none());
    }

    #[test]
    fn thread_start_and_thread_resume_serialization_maps_controls() {
        let start_line = codex_thread_start_line(
            2,
            "C:\\workspace",
            &controls(Some("gpt-5-codex"), Some("high"), Some("fullAccess")),
        );
        let start_val: Value = serde_json::from_str(&start_line).unwrap();
        assert_eq!(start_val["id"], 2);
        assert_eq!(start_val["method"], "thread/start");
        assert_eq!(start_val["params"]["cwd"], "C:\\workspace");
        assert_eq!(start_val["params"]["model"], "gpt-5-codex");
        assert_eq!(start_val["params"]["approvalPolicy"], "never");
        assert_eq!(start_val["params"]["sandbox"], "danger-full-access");

        let resume_line = codex_thread_resume_line(
            3,
            "thr-abc",
            Some("C:\\workspace"),
            &controls(None, None, Some("readOnly")),
        );
        let resume_val: Value = serde_json::from_str(&resume_line).unwrap();
        assert_eq!(resume_val["id"], 3);
        assert_eq!(resume_val["method"], "thread/resume");
        assert_eq!(resume_val["params"]["threadId"], "thr-abc");
        assert_eq!(resume_val["params"]["cwd"], "C:\\workspace");
        assert_eq!(resume_val["params"]["approvalPolicy"], "on-request");
        assert_eq!(resume_val["params"]["sandbox"], "read-only");
        assert!(resume_val["params"].get("model").is_none());

        let accept_edits_line = codex_thread_start_line(
            4,
            ".",
            &controls(None, None, Some("acceptEdits")),
        );
        let accept_val: Value = serde_json::from_str(&accept_edits_line).unwrap();
        assert_eq!(accept_val["params"]["approvalPolicy"], "on-request");
        assert_eq!(accept_val["params"]["sandbox"], "workspace-write");
    }

    #[test]
    fn turn_start_steer_and_interrupt_serialization() {
        let start_line = codex_turn_start_line(
            10,
            "thr-1",
            &controls(Some("o3"), Some("minimal"), Some("readOnly")),
            "inspect lib.rs",
        );
        let start_val: Value = serde_json::from_str(&start_line).unwrap();
        assert_eq!(start_val["id"], 10);
        assert_eq!(start_val["method"], "turn/start");
        assert_eq!(start_val["params"]["threadId"], "thr-1");
        assert_eq!(
            start_val["params"]["input"],
            json!([{ "type": "text", "text": "inspect lib.rs" }])
        );
        assert_eq!(start_val["params"]["approvalPolicy"], "on-request");
        assert_eq!(start_val["params"]["sandboxPolicy"], json!({ "type": "readOnly" }));
        assert_eq!(start_val["params"]["model"], "o3");
        assert_eq!(start_val["params"]["effort"], "low");
        assert_eq!(
            start_val["params"]["collaborationMode"],
            json!({
                "mode": "plan",
                "settings": {
                    "model": "o3",
                    "reasoning_effort": "low",
                    "developer_instructions": null
                }
            })
        );

        let steer_line = codex_turn_steer_line(11, "thr-1", "turn-9", "focus on tests");
        let steer_val: Value = serde_json::from_str(&steer_line).unwrap();
        assert_eq!(steer_val["id"], 11);
        assert_eq!(steer_val["method"], "turn/steer");
        assert_eq!(steer_val["params"]["threadId"], "thr-1");
        assert_eq!(steer_val["params"]["expectedTurnId"], "turn-9");
        assert_eq!(
            steer_val["params"]["input"],
            json!([{ "type": "text", "text": "focus on tests" }])
        );

        let interrupt_line = codex_turn_interrupt_line(12, "thr-1", "turn-9");
        let interrupt_val: Value = serde_json::from_str(&interrupt_line).unwrap();
        assert_eq!(interrupt_val["id"], 12);
        assert_eq!(interrupt_val["method"], "turn/interrupt");
        assert_eq!(interrupt_val["params"]["threadId"], "thr-1");
        assert_eq!(interrupt_val["params"]["turnId"], "turn-9");
    }

    #[test]
    fn parses_codex_notifications_and_completion_states() {
        let delta = parse_codex_line(
            r#"{"method":"item/agentMessage/delta","params":{"threadId":"t1","turnId":"u1","itemId":"m1","delta":"hello "}}"#,
            None,
            None,
        );
        assert_eq!(delta.thread_id.as_deref(), Some("t1"));
        assert_eq!(delta.events, vec![TransportEvent::Text("hello ".to_string())]);

        for activity_line in [
            r#"{"method":"item/reasoning/textDelta","params":{"delta":"thinking"}}"#,
            r#"{"method":"item/reasoning/summaryTextDelta","params":{"delta":"summary"}}"#,
            r#"{"method":"item/started","params":{"item":{"id":"cmd-1","type":"commandExecution"}}}"#,
            r#"{"method":"item/completed","params":{"item":{"id":"cmd-1","type":"commandExecution"}}}"#,
            r#"{"method":"item/commandExecution/outputDelta","params":{"delta":"ok\n"}}"#,
            r#"{"method":"item/fileChange/outputDelta","params":{"delta":"+line"}}"#,
            r#"{"method":"thread/tokenUsage/updated","params":{"tokenUsage":{"total":{"inputTokens":12,"outputTokens":4}}}}"#,
            r#"{"method":"thread/compacted","params":{"threadId":"t1"}}"#,
        ] {
            let parsed = parse_codex_line(activity_line, None, None);
            assert_eq!(
                parsed.events,
                vec![TransportEvent::Activity(activity_line.to_string())],
                "expected Activity for {activity_line}"
            );
        }

        let completed_ok = parse_codex_line(
            r#"{"method":"turn/completed","params":{"threadId":"t1","turn":{"id":"u1","status":"completed","error":null}}}"#,
            None,
            None,
        );
        assert!(completed_ok.turn_settled);
        assert_eq!(completed_ok.events, vec![TransportEvent::TurnEnded]);

        let completed_failed = parse_codex_line(
            r#"{"method":"turn/completed","params":{"threadId":"t1","turn":{"id":"u1","status":"failed","error":{"message":"sandbox denied"}}}}"#,
            None,
            None,
        );
        assert!(completed_failed.turn_settled);
        assert_eq!(
            completed_failed.events,
            vec![TransportEvent::TurnFailed("sandbox denied".to_string())]
        );

        let err_notif = parse_codex_line(
            r#"{"method":"error","params":{"error":{"message":"rate limit exceeded"}}}"#,
            None,
            None,
        );
        assert!(err_notif.turn_settled);
        assert!(matches!(
            err_notif.events.as_slice(),
            [TransportEvent::TurnFailed(msg)] if msg.contains("rate limit exceeded")
        ));

        let non_json = parse_codex_line(&"x".repeat(MAX_NOTICE_CHARS + 100), None, None);
        assert!(matches!(
            non_json.events.as_slice(),
            [TransportEvent::Notice(msg)] if msg.contains("non-json") && msg.chars().count() <= MAX_NOTICE_CHARS
        ));

        let unknown = parse_codex_line(r#"{"method":"codex/customFutureEvent","params":{"a":1}}"#, None, None);
        assert!(matches!(
            unknown.events.as_slice(),
            [TransportEvent::Notice(msg)] if msg.contains("codex/customFutureEvent") && msg.contains("schema=")
        ));
    }

    #[test]
    fn reverse_server_requests_preserve_exact_json_id_type_and_emit_expected_events() {
        for method in [
            "item/commandExecution/requestApproval",
            "item/fileChange/requestApproval",
            "execCommandApproval",
            "applyPatchApproval",
            "item/tool/requestUserInput",
            "mcpServer/elicitation/request",
        ] {
            let num_req = format!(r#"{{"id":42,"method":"{method}","params":{{"itemId":"i1"}}}}"#);
            let parsed_num = parse_codex_line(&num_req, None, None);
            assert_eq!(
                parsed_num.pending_server_request,
                Some(("42".to_string(), json!(42)))
            );
            assert_eq!(parsed_num.events, vec![TransportEvent::Activity(num_req)]);

            let str_req = format!(r#"{{"id":"42","method":"{method}","params":{{"itemId":"i1"}}}}"#);
            let parsed_str = parse_codex_line(&str_req, None, None);
            assert_eq!(
                parsed_str.pending_server_request,
                Some(("42".to_string(), json!("42")))
            );
            assert_eq!(parsed_str.events, vec![TransportEvent::Activity(str_req)]);
        }

        let unknown_req = r#"{"id":"srv-99","method":"custom/unknownPrompt","params":{}}"#;
        let parsed_unknown = parse_codex_line(unknown_req, None, None);
        assert_eq!(
            parsed_unknown.pending_server_request,
            Some(("srv-99".to_string(), json!("srv-99")))
        );
        assert_eq!(
            parsed_unknown.events,
            vec![TransportEvent::UnhandledRequest {
                id: "srv-99".to_string()
            }]
        );

        let reply_num: Value = serde_json::from_str(
            &codex_approval_reply(&json!(42), "allowOnce").unwrap(),
        )
        .unwrap();
        assert_eq!(reply_num["id"], json!(42));
        assert!(reply_num["id"].is_number());
        assert_eq!(reply_num["result"]["decision"], "accept");

        let reply_str: Value = serde_json::from_str(
            &codex_approval_reply(&json!("42"), "allowForSession").unwrap(),
        )
        .unwrap();
        assert_eq!(reply_str["id"], json!("42"));
        assert!(reply_str["id"].is_string());
        assert_eq!(reply_str["result"]["decision"], "acceptForSession");

        let reply_risky: Value = serde_json::from_str(
            &codex_approval_reply(&json!(43), "allowRiskyCommandsForSession").unwrap(),
        )
        .unwrap();
        assert_eq!(reply_risky["id"], json!(43));
        assert_eq!(reply_risky["result"]["decision"], "accept");

        let input_reply: Value = serde_json::from_str(
            &codex_user_input_reply(&json!("q-7"), json!({ "q1": { "answers": ["yes"] } }))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(input_reply["id"], json!("q-7"));
        assert_eq!(input_reply["result"]["answers"]["q1"]["answers"][0], "yes");

        let elicit_reply: Value = serde_json::from_str(
            &codex_elicitation_reply(&json!(7), "decline", None, None).unwrap(),
        )
        .unwrap();
        assert_eq!(elicit_reply["id"], json!(7));
        assert_eq!(elicit_reply["result"]["action"], "decline");

        let err_reply: Value = serde_json::from_str(
            &codex_rpc_error_reply(&json!("e-1"), -32601, "not handled").unwrap(),
        )
        .unwrap();
        assert_eq!(err_reply["id"], json!("e-1"));
        assert_eq!(err_reply["error"]["code"], -32601);

        assert!(codex_approval_reply(&Value::Null, "allowOnce").is_err());
        assert!(codex_rpc_result_reply(&json!("  "), json!({})).is_err());
    }

    #[test]
    fn missing_binary_and_wrong_driver_fail_closed() {
        let mut wrong_driver = CodexAppServerSession::with_program(
            PersistentControls::default(),
            Some(PathBuf::from("codex")),
        );
        let mut bad_spec = codex_spec();
        bad_spec.driver = "grok".to_string();
        let err = wrong_driver.spawn(&bad_spec).unwrap_err();
        assert!(err.contains("does not speak the codex app-server wire"));
        assert_eq!(wrong_driver.spawn_count(), 0);
        assert!(!wrong_driver.is_alive());

        let mut missing = CodexAppServerSession::with_program(
            PersistentControls::default(),
            Some(PathBuf::from("kite-missing-codex-binary")),
        );
        let err = missing
            .spawn(&codex_spec())
            .expect_err("missing codex binary must fail closed");
        assert!(
            err.contains("kite-missing-codex-binary"),
            "error should name the missing binary: {err}"
        );
        assert_eq!(missing.spawn_count(), 0);
        assert!(!missing.is_alive());
        assert!(missing.drain().is_empty());
        assert!(missing.write_turn("hello").is_err());
        assert!(missing.write_frame(r#"{"jsonrpc":"2.0","id":1,"result":{}}"#).is_err());
    }

    #[test]
    fn bidirectional_session_handshake_turns_steer_interrupt_and_reverse_id_preservation() {
        let (stdin_reader, stdin_writer) = PipeHandle::pair();
        let (stdout_reader, stdout_writer) = PipeHandle::pair();

        let written_frames = Arc::new(Mutex::new(Vec::<Value>::new()));
        let recorded = Arc::clone(&written_frames);
        let server_stdout = stdout_writer;

        let server = std::thread::spawn(move || {
            let mut reader = BufReader::new(stdin_reader);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let trimmed = line.trim().to_string();
                line.clear();
                if trimmed.is_empty() {
                    continue;
                }
                let val: Value = serde_json::from_str(&trimmed).expect("client sent valid JSON");
                recorded.lock().unwrap().push(val.clone());
                let method = val.get("method").and_then(Value::as_str).unwrap_or("");
                let id = val.get("id").cloned();
                match method {
                    "initialize" => {
                        server_stdout.write_line(
                            &json!({ "id": id.unwrap(), "result": { "userAgent": "codex-test" } })
                                .to_string(),
                        );
                    }
                    "initialized" => {}
                    "thread/start" => {
                        server_stdout.write_line(
                            &json!({
                                "id": id.unwrap(),
                                "result": { "thread": { "id": "thr-live-1" } }
                            })
                            .to_string(),
                        );
                    }
                    "turn/start" => {
                        let req_id = id.unwrap();
                        server_stdout.write_line(
                            &json!({
                                "id": req_id,
                                "result": { "turn": { "id": "turn-live-1", "status": "inProgress" } }
                            })
                            .to_string(),
                        );
                        server_stdout.write_line(
                            &json!({
                                "method": "turn/started",
                                "params": { "threadId": "thr-live-1", "turn": { "id": "turn-live-1" } }
                            })
                            .to_string(),
                        );
                        server_stdout.write_line(
                            &json!({
                                "method": "item/agentMessage/delta",
                                "params": { "threadId": "thr-live-1", "turnId": "turn-live-1", "delta": "hi " }
                            })
                            .to_string(),
                        );
                        server_stdout.write_line(
                            &json!({
                                "id": "42",
                                "method": "item/commandExecution/requestApproval",
                                "params": { "threadId": "thr-live-1", "itemId": "cmd-1", "command": "echo hi" }
                            })
                            .to_string(),
                        );
                    }
                    "turn/steer" => {
                        server_stdout.write_line(
                            &json!({
                                "id": id.unwrap(),
                                "result": { "turnId": "turn-live-1" }
                            })
                            .to_string(),
                        );
                    }
                    "turn/interrupt" => {
                        server_stdout.write_line(
                            &json!({
                                "id": id.unwrap(),
                                "result": {}
                            })
                            .to_string(),
                        );
                        server_stdout.write_line(
                            &json!({
                                "method": "turn/completed",
                                "params": { "threadId": "thr-live-1", "turn": { "id": "turn-live-1", "status": "interrupted" } }
                            })
                            .to_string(),
                        );
                    }
                    _ => {}
                }
            }
        });

        let mut session = CodexAppServerSession::new(controls(
            Some("gpt-5-codex"),
            Some("high"),
            Some("acceptEdits"),
        ));
        session
            .spawn_with_pipes(
                &codex_spec(),
                Box::new(stdin_writer),
                Box::new(stdout_reader),
                None,
            )
            .expect("handshake should succeed");

        assert_eq!(session.spawn_count(), 1);
        assert!(session.is_alive());
        assert_eq!(session.resume_handle().as_deref(), Some("thr-live-1"));

        // First write_turn -> turn/start
        session.write_turn("first prompt").expect("turn/start");

        // Wait until turn-live-1 and reverse request arrive
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut seen_events = Vec::new();
        while Instant::now() < deadline {
            seen_events.extend(session.drain());
            let has_approval = seen_events
                .iter()
                .any(|ev| matches!(ev, TransportEvent::Activity(raw) if raw.contains("requestApproval")));
            if has_approval {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(
            seen_events
                .iter()
                .any(|ev| matches!(ev, TransportEvent::Text(t) if t == "hi ")),
            "expected text delta in {seen_events:?}"
        );

        // Reply to reverse request with numeric 42 even though server sent string "42":
        // write_frame must restore exact JSON String "42".
        session
            .write_frame(r#"{"jsonrpc":"2.0","id":42,"result":{"decision":"accept"}}"#)
            .expect("write_frame reply");

        // Second write_turn while active -> turn/steer with expectedTurnId
        session.write_turn("steer prompt").expect("turn/steer");

        // Interrupt active turn -> turn/interrupt -> turn/completed
        session.interrupt().expect("interrupt");

        let end_deadline = Instant::now() + Duration::from_secs(3);
        let mut settled = false;
        while Instant::now() < end_deadline {
            for ev in session.drain() {
                if ev == TransportEvent::TurnEnded {
                    settled = true;
                }
            }
            if settled {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(settled, "interrupt should settle turn with TurnEnded");

        // Next write_turn after turn/completed must emit a fresh turn/start, not turn/steer.
        session.write_turn("second turn").expect("fresh turn/start");

        session.stop().expect("stop");
        assert!(!session.is_alive());
        server.join().unwrap();

        let frames = written_frames.lock().unwrap();
        let methods: Vec<&str> = frames
            .iter()
            .filter_map(|f| f.get("method").and_then(Value::as_str))
            .collect();
        assert_eq!(
            methods,
            vec![
                "initialize",
                "initialized",
                "thread/start",
                "turn/start",
                "turn/steer",
                "turn/interrupt",
                "turn/start",
            ]
        );

        let steer_frame = frames
            .iter()
            .find(|f| f.get("method").and_then(Value::as_str) == Some("turn/steer"))
            .expect("steer frame");
        assert_eq!(steer_frame["params"]["expectedTurnId"], "turn-live-1");

        let interrupt_frame = frames
            .iter()
            .find(|f| f.get("method").and_then(Value::as_str) == Some("turn/interrupt"))
            .expect("interrupt frame");
        assert_eq!(interrupt_frame["params"]["threadId"], "thr-live-1");
        assert_eq!(interrupt_frame["params"]["turnId"], "turn-live-1");

        let reply_frame = frames
            .iter()
            .find(|f| f.get("method").is_none() && f.get("result").is_some())
            .expect("reply frame written to stdin");
        assert_eq!(reply_frame["id"], json!("42"));
        assert!(reply_frame["id"].is_string());
    }

    #[test]
    fn thread_resume_and_handshake_failure_behavior() {
        // 1. Resume path sends thread/resume with provided handle.
        let (stdin_reader, stdin_writer) = PipeHandle::pair();
        let (stdout_reader, stdout_writer) = PipeHandle::pair();
        let recorded = Arc::new(Mutex::new(Vec::<Value>::new()));
        let recorded_clone = Arc::clone(&recorded);
        let server = std::thread::spawn(move || {
            let mut reader = BufReader::new(stdin_reader);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let trimmed = line.trim().to_string();
                line.clear();
                if trimmed.is_empty() {
                    continue;
                }
                let val: Value = serde_json::from_str(&trimmed).unwrap();
                recorded_clone.lock().unwrap().push(val.clone());
                match val.get("method").and_then(Value::as_str) {
                    Some("initialize") => {
                        stdout_writer
                            .write_line(&json!({ "id": val["id"], "result": {} }).to_string());
                    }
                    Some("thread/resume") => {
                        stdout_writer.write_line(
                            &json!({ "id": val["id"], "result": { "thread": { "id": "thr-resumed-9" } } }).to_string(),
                        );
                    }
                    _ => {}
                }
            }
        });

        let mut spec = codex_spec();
        spec.resume_handle = Some("thr-resumed-9".to_string());
        let mut session = CodexAppServerSession::new(PersistentControls::default());
        session
            .spawn_with_pipes(&spec, Box::new(stdin_writer), Box::new(stdout_reader), None)
            .expect("resume handshake succeeds");
        assert_eq!(session.resume_handle().as_deref(), Some("thr-resumed-9"));
        session.stop().unwrap();
        server.join().unwrap();

        let frames = recorded.lock().unwrap();
        assert_eq!(frames[2]["method"], "thread/resume");
        assert_eq!(frames[2]["params"]["threadId"], "thr-resumed-9");

        // 2. Error response on initialize fails closed cleanly.
        let (err_stdin_reader, err_stdin_writer) = PipeHandle::pair();
        let (err_stdout_reader, err_stdout_writer) = PipeHandle::pair();
        let err_server = std::thread::spawn(move || {
            let mut reader = BufReader::new(err_stdin_reader);
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) > 0 {
                let val: Value = serde_json::from_str(line.trim()).unwrap();
                err_stdout_writer.write_line(
                    &json!({
                        "id": val["id"],
                        "error": { "code": -32000, "message": "unsupported protocol" }
                    })
                    .to_string(),
                );
            }
        });

        let mut failing = CodexAppServerSession::new(PersistentControls::default());
        let err = failing
            .spawn_with_pipes(
                &codex_spec(),
                Box::new(err_stdin_writer),
                Box::new(err_stdout_reader),
                None,
            )
            .expect_err("initialize error must fail closed");
        assert!(err.contains("unsupported protocol"), "{err}");
        assert_eq!(failing.spawn_count(), 0);
        assert!(!failing.is_alive());
        err_server.join().unwrap();
    }

    #[test]
    fn codex_thread_name_updated_emits_title_updated_preserving_thread_id() {
        let empty = parse_codex_line(
            r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"threadId":"thr-1"}}"#,
            None,
            None,
        );
        assert_eq!(empty.thread_id.as_deref(), Some("thr-1"));
        assert!(empty.events.is_empty());

        let blank = parse_codex_line(
            r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"threadId":"thr-1","threadName":"   "}}"#,
            None,
            None,
        );
        assert_eq!(blank.thread_id.as_deref(), Some("thr-1"));
        assert!(blank.events.is_empty());

        for (payload, expected) in [
            (
                r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"threadId":"thr-1","threadName":"  Fix OAuth Login  "}}"#,
                "Fix OAuth Login",
            ),
            (
                r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"thread_id":"thr-1","thread_name":"Snake Case Title"}}"#,
                "Snake Case Title",
            ),
            (
                r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"threadId":"thr-1","name":"Param Name"}}"#,
                "Param Name",
            ),
            (
                r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"threadId":"thr-1","title":"Param Title"}}"#,
                "Param Title",
            ),
            (
                r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"thread":{"id":"thr-1","name":"Nested Name"}}}"#,
                "Nested Name",
            ),
            (
                r#"{"jsonrpc":"2.0","method":"thread/name/updated","params":{"thread":{"id":"thr-1","title":"Nested Title"}}}"#,
                "Nested Title",
            ),
        ] {
            let parsed = parse_codex_line(payload, None, None);
            assert_eq!(parsed.thread_id.as_deref(), Some("thr-1"));
            assert_eq!(
                parsed.events,
                vec![TransportEvent::TitleUpdated(expected.to_string())]
            );
        }
    }
}
