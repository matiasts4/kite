//! Dialect adapters isolating provider-specific ACP protocol quirks into pure functions.

use serde_json::{json, Value};

/// Identifies the ACP behavioral dialect for a provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AcpDialectId {
    Base,
    Antigravity,
    Grok,
    Cursor,
    Copilot,
    Kimi,
    Droid,
    OpenCode,
    Kiro,
    Cline,
    Goose,
    QwenCode,
    Hermes,
    Aug,
    Devin,
    Omp,
    Kilo,
    MimoCode,
    CodeBuddy,
}

/// Normalized interpretation of a provider-initiated JSON-RPC reverse request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcpRequestPresentation {
    Approval {
        normalized_method: &'static str,
        warning: Option<String>,
    },
    Question {
        normalized_method: &'static str,
        skip_sentinel: Option<&'static str>,
    },
    Plan {
        normalized_method: &'static str,
    },
    Elicitation {
        allow_other: bool,
    },
    AutoAck {
        result: Value,
    },
    AutoReject {
        code: i64,
        message: &'static str,
    },
    Unhandled,
}

/// How a settled reverse request maps onto a JSON-RPC reply shape.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcpRequestSettlement {
    PermissionOutcome,
    QuestionAnswer {
        skip_sentinel: Option<&'static str>,
    },
    PlanAck,
    ElicitationAction,
    AutoAck(Value),
    MethodNotHandled,
}

impl AcpDialectId {
    /// Returns the `clientCapabilities` object sent on `initialize`.
    /// Defaults strictly to `{}` unless the dialect requires a specific opt-in.
    pub fn client_capabilities(&self) -> Value {
        match self {
            Self::Kimi | Self::Droid | Self::Devin => json!({
                "elicitation": { "form": {} }
            }),
            Self::Kiro => json!({
                "_meta": { "kiro": { "hooks": true } }
            }),
            _ => json!({}),
        }
    }

    /// Returns whether the given JSON-RPC notification method carries an ACP session update.
    pub fn is_session_update_method(&self, method: &str) -> bool {
        if method == "session/update" {
            return true;
        }
        matches!(self, Self::Grok)
            && matches!(method, "_x.ai/session/update" | "x.ai/session/update")
    }

    /// Normalizes a `tool_call`, `tool_call_update`, or `tool_call_content_chunk` payload
    /// in a pure manner without mutating unrelated fields.
    pub fn normalize_tool_update(&self, update: &Value) -> Value {
        let mut normalized = update.clone();
        let Some(obj) = normalized.as_object_mut() else {
            return normalized;
        };

        match self {
            Self::Antigravity => {
                if obj.get("securityWarning").is_none() {
                    if let Some(warn) = obj
                        .get("_meta")
                        .and_then(|m| m.get("agy.security.warning"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        obj.insert("securityWarning".to_string(), json!(warn));
                    }
                }
            }
            Self::Grok => {
                if obj.get("toolName").is_none() {
                    if let Some(name) = obj
                        .get("_meta")
                        .and_then(|m| m.get("x.ai/toolName").or_else(|| m.get("toolName")))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        obj.insert("toolName".to_string(), json!(name));
                    }
                }
            }
            Self::Cursor => {
                if obj.get("skipped").is_none() {
                    let text = collect_update_text_value(obj);
                    if text.contains("__ask_question_skip__") {
                        obj.insert("skipped".to_string(), json!(true));
                    }
                }
            }
            Self::Copilot => {
                let text = collect_update_text_value(obj);
                if let Some(code) = parse_copilot_shell_exit(&text) {
                    set_exit_code_and_status(obj, code);
                }
            }
            Self::Kimi => {
                let text = collect_update_text_value(obj);
                if let Some(action) = parse_kimi_approval_action(&text) {
                    if obj.get("approvalAction").is_none() {
                        obj.insert("approvalAction".to_string(), json!(action));
                    }
                    if obj
                        .get("title")
                        .and_then(Value::as_str)
                        .is_none_or(|s| s.trim().is_empty())
                    {
                        obj.insert("title".to_string(), json!(format!("Approve: {action}")));
                    }
                }
            }
            Self::Droid => {
                let text = collect_update_text_value(obj);
                if let Some(code) = parse_bracket_exit_code(&text, "[Process exited with code ") {
                    set_exit_code_and_status(obj, code);
                }
            }
            Self::OpenCode => {
                let text = collect_update_text_value(obj);
                if let Some(kind) = classify_opencode_error_kind(&text, obj) {
                    if obj.get("errorKind").is_none() {
                        obj.insert("errorKind".to_string(), json!(kind));
                    }
                }
            }
            Self::Kiro => {
                normalize_kiro_uris_in_value(obj);
            }
            Self::Cline => {
                normalize_cline_batch_result(obj);
            }
            Self::Goose => {
                promote_snake_exit_code(obj);
                if let Some(options) = obj.get("options").cloned() {
                    obj.insert("options".to_string(), self.normalize_permission_options(&options));
                }
            }
            Self::QwenCode => {
                normalize_qwen_shell_result(obj);
            }
            Self::Hermes => {
                let text = collect_update_text_value(obj);
                if let Some(code) = parse_hermes_terminal_exit_code(&text) {
                    set_exit_code_and_status(obj, code);
                }
            }
            Self::Aug => {
                let text = collect_update_text_value(obj);
                if let Some(code) = parse_prefixed_exit_code(&text, "Command exited with code ") {
                    set_exit_code_and_status(obj, code);
                }
            }
            Self::Devin | Self::Kilo | Self::MimoCode | Self::Base => {
                promote_snake_exit_code(obj);
            }
            Self::Omp => {
                strip_omp_command_echo(obj);
            }
            Self::CodeBuddy => {
                if obj.get("toolName").is_none() {
                    if let Some(name) = obj
                        .get("_meta")
                        .and_then(|m| m.get("codebuddy.ai/toolName"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        obj.insert("toolName".to_string(), json!(name));
                    }
                }
                let text = collect_update_text_value(obj);
                normalize_codebuddy_shell_output(obj, &text);
            }
        }

        normalized
    }

    /// Maps Goose-style snake_case permission option ids/labels onto readable labels.
    pub fn normalize_permission_options(&self, options: &Value) -> Value {
        let Some(arr) = options.as_array() else {
            return options.clone();
        };
        let mapped: Vec<Value> = arr
            .iter()
            .map(|item| {
                let Some(obj) = item.as_object() else {
                    return item.clone();
                };
                let mut cloned = obj.clone();
                let id_or_kind = cloned
                    .get("optionId")
                    .or_else(|| cloned.get("id"))
                    .or_else(|| cloned.get("kind"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let mapped_label = match id_or_kind {
                    "allow_once" => Some("Allow once"),
                    "allow_always" | "allow_for_session" => Some("Always allow"),
                    "reject_once" | "deny" => Some("Deny"),
                    "reject_always" => Some("Deny always"),
                    _ => None,
                };
                if let Some(label) = mapped_label {
                    let missing_name = cloned
                        .get("name")
                        .and_then(Value::as_str)
                        .is_none_or(|s| s.trim().is_empty() || s == id_or_kind);
                    if missing_name {
                        cloned.insert("name".to_string(), json!(label));
                    }
                    if cloned.get("label").is_none() {
                        cloned.insert("label".to_string(), json!(label));
                    }
                }
                Value::Object(cloned)
            })
            .collect();
        Value::Array(mapped)
    }

    /// Extracts the canonical tool name from a tool update payload.
    pub fn tool_name(&self, update: &Value) -> Option<String> {
        if matches!(self, Self::CodeBuddy) {
            if let Some(name) = update
                .pointer("/_meta/codebuddy.ai~1toolName")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(name.to_string());
            }
        }

        for pointer in [
            "/toolName",
            "/tool_name",
            "/name",
            "/tool",
            "/rawInput/tool",
            "/_meta/toolName",
        ] {
            if let Some(name) = update
                .pointer(pointer)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(name.to_string());
            }
        }

        if matches!(self, Self::Kimi) {
            let text = update
                .as_object()
                .map(collect_update_text_value)
                .unwrap_or_default();
            if parse_kimi_approval_action(&text).is_some() {
                return Some("approval".to_string());
            }
        }

        let kind = update
            .get("kind")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())?;
        let mapped = match kind.to_ascii_lowercase().as_str() {
            "execute" | "command" => "bash",
            "edit" | "write" => "edit_file",
            "read" => "read_file",
            other => return Some(other.to_string()),
        };
        Some(mapped.to_string())
    }

    /// Interprets a provider-initiated JSON-RPC reverse request according to dialect rules.
    pub fn request_presentation(&self, method: &str, params: &Value) -> AcpRequestPresentation {
        match self {
            Self::Antigravity => {
                if matches!(method, "session/request_permission" | "permission/request") {
                    if let Some(id) = extract_request_correlation_id(params) {
                        if id.starts_with("interaction_") {
                            return AcpRequestPresentation::Question {
                                normalized_method: "ask_user_question",
                                skip_sentinel: None,
                            };
                        }
                    }
                    let warning = extract_agy_security_warning(params);
                    return AcpRequestPresentation::Approval {
                        normalized_method: "session/request_permission",
                        warning,
                    };
                }
            }
            Self::Grok => match method {
                "x.ai/ask_user_question" | "_x.ai/ask_user_question" | "AskUserQuestion" => {
                    return AcpRequestPresentation::Question {
                        normalized_method: "x.ai/ask_user_question",
                        skip_sentinel: None,
                    };
                }
                "x.ai/exit_plan_mode" | "_x.ai/exit_plan_mode" => {
                    return AcpRequestPresentation::Plan {
                        normalized_method: "x.ai/exit_plan_mode",
                    };
                }
                "x.ai/session_notification" | "_x.ai/session_notification" => {
                    return AcpRequestPresentation::AutoAck { result: json!({}) };
                }
                _ => {}
            },
            Self::Cursor => match method {
                "cursor/ask_question" => {
                    return AcpRequestPresentation::Question {
                        normalized_method: "cursor/ask_question",
                        skip_sentinel: Some("__ask_question_skip__"),
                    };
                }
                "cursor/create_plan" => {
                    return AcpRequestPresentation::Plan {
                        normalized_method: "cursor/create_plan",
                    };
                }
                _ => {}
            },
            Self::QwenCode => match method {
                "craft/drainMidTurnQueue" => {
                    return AcpRequestPresentation::AutoAck { result: json!({}) };
                }
                "_qwencode/start_turn" => {
                    return AcpRequestPresentation::AutoAck {
                        result: json!({ "ok": true }),
                    };
                }
                _ => {}
            },
            Self::Hermes => {
                if matches!(method, "session/request_permission" | "permission/request") {
                    if let Some(id) = extract_request_correlation_id(params) {
                        if id.starts_with("clarify-") || id.starts_with("model-confirm-") {
                            return AcpRequestPresentation::Question {
                                normalized_method: "ask_user_question",
                                skip_sentinel: None,
                            };
                        }
                    }
                }
            }
            Self::Kimi | Self::Droid => {
                if is_elicitation_method(method) {
                    return AcpRequestPresentation::Elicitation { allow_other: true };
                }
            }
            Self::Devin => {
                if is_elicitation_method(method) {
                    if is_devin_cloud_setup(params) {
                        return AcpRequestPresentation::AutoReject {
                            code: -32601,
                            message: "cloudSetup elicitation is blocked",
                        };
                    }
                    if is_devin_allow_other(params) {
                        return AcpRequestPresentation::Elicitation { allow_other: true };
                    }
                    return AcpRequestPresentation::AutoReject {
                        code: -32601,
                        message: "elicitation form requires cognition.ai/allowOther",
                    };
                }
            }
            _ => {}
        }

        match method {
            "session/request_permission" | "permission/request" => {
                AcpRequestPresentation::Approval {
                    normalized_method: "session/request_permission",
                    warning: None,
                }
            }
            "AskUserQuestion" | "ask_user_question" => AcpRequestPresentation::Question {
                normalized_method: "AskUserQuestion",
                skip_sentinel: None,
            },
            _ => AcpRequestPresentation::Unhandled,
        }
    }

    /// Maps a reverse-request method onto its settlement reply shape.
    pub fn settle_request(&self, method: &str) -> AcpRequestSettlement {
        match method {
            "session/request_permission" | "permission/request" => {
                AcpRequestSettlement::PermissionOutcome
            }
            "AskUserQuestion"
            | "ask_user_question"
            | "x.ai/ask_user_question"
            | "_x.ai/ask_user_question" => AcpRequestSettlement::QuestionAnswer {
                skip_sentinel: None,
            },
            "cursor/ask_question" if matches!(self, Self::Cursor) => {
                AcpRequestSettlement::QuestionAnswer {
                    skip_sentinel: Some("__ask_question_skip__"),
                }
            }
            "x.ai/exit_plan_mode" | "_x.ai/exit_plan_mode" | "cursor/create_plan" => {
                AcpRequestSettlement::PlanAck
            }
            m if is_elicitation_method(m) => AcpRequestSettlement::ElicitationAction,
            "x.ai/session_notification" | "_x.ai/session_notification"
                if matches!(self, Self::Grok) =>
            {
                AcpRequestSettlement::AutoAck(json!({}))
            }
            "craft/drainMidTurnQueue" if matches!(self, Self::QwenCode) => {
                AcpRequestSettlement::AutoAck(json!({}))
            }
            "_qwencode/start_turn" if matches!(self, Self::QwenCode) => {
                AcpRequestSettlement::AutoAck(json!({ "ok": true }))
            }
            _ => AcpRequestSettlement::MethodNotHandled,
        }
    }

    /// Detects signed-out / missing-auth diagnostics in CLI stderr, error frames, or text.
    pub fn detect_signed_out(&self, text_or_error: &str) -> bool {
        let lower = text_or_error.to_ascii_lowercase();
        if lower.trim().is_empty() {
            return false;
        }
        const COMMON_PATTERNS: &[&str] = &[
            "not logged in",
            "not authenticated",
            "unauthenticated",
            "authentication required",
            "auth required",
            "please login",
            "please log in",
            "please sign in",
            "sign in required",
            "login required",
            "invalid api key",
            "401 unauthorized",
            "session expired",
            "token expired",
            "not signed in",
        ];
        if COMMON_PATTERNS.iter().any(|p| lower.contains(p)) {
            return true;
        }

        let specific: &[&str] = match self {
            Self::Antigravity => &["agy login", "no credentials", "re-authenticate"],
            Self::Grok => &["grok_api_key", "xai_api_key", "grok login"],
            Self::Cursor => &["cursor-agent login", "cursor_api_key"],
            Self::Copilot => &["gh auth login", "copilot auth"],
            Self::Kimi => &["kimi_api_key", "moonshot_api_key", "kimi login"],
            Self::Droid => &["factory_api_key", "droid login"],
            Self::OpenCode | Self::Kilo | Self::MimoCode => {
                &["provider auth", "no provider configured"]
            }
            Self::Kiro => &["kiro-cli login"],
            Self::Cline => &["cline auth", "api key not configured"],
            Self::Goose => &[
                "missing config",
                "no configuration found",
                "goose configure",
                "provider not configured",
            ],
            Self::QwenCode => &["qwen login", "dashscope_api_key"],
            Self::Hermes => &["hermes login", "hermes setup"],
            Self::Aug => &["no api key found", "auggie login"],
            Self::Devin => &["devin login"],
            Self::Omp => &["no api key found for ", "no api key"],
            Self::CodeBuddy => &["codebuddy login"],
            Self::Base => &[],
        };
        specific.iter().any(|p| lower.contains(p))
    }

    /// Classifies an error string into a stable diagnostic category (`signed_out`, `quota`,
    /// `rate_limit`, or `missing_config`).
    pub fn classify_error(&self, text_or_error: &str) -> Option<&'static str> {
        let lower = text_or_error.to_ascii_lowercase();
        if matches!(self, Self::Goose)
            && (lower.contains("missing config") || lower.contains("no configuration found"))
        {
            return Some("missing_config");
        }
        if self.detect_signed_out(text_or_error) {
            return Some("signed_out");
        }
        if lower.contains("provider.quota")
            || lower.contains("quota exceeded")
            || lower.contains("insufficient_quota")
        {
            return Some("quota");
        }
        if lower.contains("rate-limit") || lower.contains("rate limit") || lower.contains("429") {
            return Some("rate_limit");
        }
        None
    }

    /// Returns the dialect-specific slash command used for manual context compaction, if any.
    pub fn compact_command(&self) -> Option<&'static str> {
        match self {
            Self::Hermes => Some("/compress"),
            Self::Omp => Some("/compact"),
            _ => None,
        }
    }

    /// Detects whether a provider reply is acknowledging a compaction request.
    pub fn is_compaction_reply(&self, text: &str) -> bool {
        if !matches!(self, Self::Omp | Self::Hermes) {
            return false;
        }
        let lower = text.to_ascii_lowercase();
        lower.contains("compacted")
            || lower.contains("context compacted")
            || lower.contains("conversation compressed")
            || lower.contains("history compressed")
    }

    /// Returns slash commands advertised by the CLI that Kite must hide from the user.
    pub fn withheld_commands(&self) -> &'static [&'static str] {
        match self {
            Self::Copilot => &["allow-all", "permissions", "autopilot"],
            _ => &[],
        }
    }

    /// Returns `true` when the ACP agent cannot accept image parts in `session/prompt`.
    pub fn drops_prompt_images(&self) -> bool {
        matches!(self, Self::Cline)
    }

    /// Returns `true` when the dialect supports reactive wakeup notifications.
    pub fn reactive_wakeups(&self) -> bool {
        matches!(self, Self::Antigravity)
    }

    /// Returns the provider's native interaction modes.
    pub fn interaction_modes(&self) -> &'static [&'static str] {
        match self {
            Self::Antigravity => &["default", "plan", "accept-edits", "auto"],
            Self::Grok => &["default", "auto", "dontAsk", "bypassPermissions"],
            Self::Cursor => &["agent", "plan", "ask"],
            Self::OpenCode => &["build", "plan"],
            Self::Cline => &["act", "plan"],
            Self::Kilo | Self::MimoCode => &["code", "plan"],
            Self::Copilot | Self::QwenCode => &["default", "plan"],
            _ => &["default"],
        }
    }
}

fn is_elicitation_method(method: &str) -> bool {
    matches!(
        method,
        "elicitation/create" | "session/elicitation" | "elicitation/request" | "elicitation"
    )
}

fn extract_request_correlation_id(params: &Value) -> Option<&str> {
    [
        "/toolCallId",
        "/tool_call_id",
        "/toolCall/toolCallId",
        "/toolCall/id",
        "/tool_call/tool_call_id",
        "/id",
        "/questionId",
    ]
    .iter()
    .filter_map(|ptr| params.pointer(ptr).and_then(Value::as_str))
    .map(str::trim)
    .find(|s| !s.is_empty())
}

fn extract_agy_security_warning(params: &Value) -> Option<String> {
    [
        "/_meta/agy.security.warning",
        "/securityWarning",
        "/toolCall/_meta/agy.security.warning",
        "/toolCall/securityWarning",
    ]
    .iter()
    .filter_map(|ptr| params.pointer(ptr).and_then(Value::as_str))
    .map(str::trim)
    .find(|s| !s.is_empty())
    .map(str::to_string)
}

fn is_devin_cloud_setup(params: &Value) -> bool {
    for ptr in [
        "/_meta/cognition.ai~1kind",
        "/kind",
        "/type",
        "/requestedSchema/title",
        "/message",
    ] {
        if let Some(val) = params.pointer(ptr).and_then(Value::as_str) {
            let lower = val.to_ascii_lowercase();
            if lower.contains("cloudsetup") || lower.contains("cloud_setup") {
                return true;
            }
        }
    }
    false
}

fn is_devin_allow_other(params: &Value) -> bool {
    [
        "/_meta/cognition.ai~1allowOther",
        "/cognition.ai~1allowOther",
        "/requestedSchema/cognition.ai~1allowOther",
        "/allowOther",
    ]
    .iter()
    .filter_map(|ptr| params.pointer(ptr).and_then(Value::as_bool))
    .any(|allowed| allowed)
}

fn collect_update_text_value(obj: &serde_json::Map<String, Value>) -> String {
    let mut parts = Vec::new();
    for key in ["text", "output", "stdout", "stderr", "message", "error"] {
        if let Some(s) = obj.get(key).and_then(Value::as_str) {
            if !s.is_empty() {
                parts.push(s.to_string());
            }
        }
    }
    if let Some(s) = obj
        .get("rawOutput")
        .and_then(|v| v.as_str().or_else(|| v.get("text").and_then(Value::as_str)))
    {
        if !s.is_empty() {
            parts.push(s.to_string());
        }
    }
    if let Some(content) = obj.get("content") {
        if let Some(s) = content.get("text").and_then(Value::as_str) {
            if !s.is_empty() {
                parts.push(s.to_string());
            }
        } else if let Some(arr) = content.as_array() {
            for item in arr {
                if let Some(s) = item
                    .get("text")
                    .or_else(|| item.pointer("/content/text"))
                    .and_then(Value::as_str)
                {
                    if !s.is_empty() {
                        parts.push(s.to_string());
                    }
                }
            }
        }
    }
    parts.join("\n")
}

fn set_exit_code_and_status(obj: &mut serde_json::Map<String, Value>, code: i64) {
    if obj.get("exitCode").is_none() {
        obj.insert("exitCode".to_string(), json!(code));
    }
    if code != 0 {
        let should_mark_failed = obj
            .get("status")
            .and_then(Value::as_str)
            .is_none_or(|s| matches!(s, "" | "completed" | "done" | "finished" | "in_progress"));
        if should_mark_failed {
            obj.insert("status".to_string(), json!("failed"));
        }
    }
}

fn promote_snake_exit_code(obj: &mut serde_json::Map<String, Value>) {
    if let Some(code) = obj
        .get("exit_code")
        .or_else(|| obj.get("rawOutput").and_then(|v| v.get("exit_code")))
        .and_then(Value::as_i64)
    {
        set_exit_code_and_status(obj, code);
    }
}

fn parse_signed_int_prefix(raw: &str) -> Option<i64> {
    let trimmed = raw.trim_start();
    let end = trimmed
        .char_indices()
        .take_while(|&(idx, ch)| ch.is_ascii_digit() || (idx == 0 && ch == '-'))
        .map(|(idx, ch)| idx + ch.len_utf8())
        .last()?;
    trimmed[..end].parse::<i64>().ok()
}

fn parse_copilot_shell_exit(text: &str) -> Option<i64> {
    for marker in ["shell_exit:", "shell_exit=", "<shell_exit>"] {
        if let Some(pos) = text.rfind(marker) {
            let rest = &text[pos + marker.len()..];
            if let Some(code) = parse_signed_int_prefix(rest) {
                return Some(code);
            }
        }
    }
    None
}

fn parse_bracket_exit_code(text: &str, prefix: &str) -> Option<i64> {
    let pos = text.rfind(prefix)?;
    let rest = &text[pos + prefix.len()..];
    parse_signed_int_prefix(rest)
}

fn parse_prefixed_exit_code(text: &str, prefix: &str) -> Option<i64> {
    let pos = text.rfind(prefix)?;
    let rest = &text[pos + prefix.len()..];
    parse_signed_int_prefix(rest)
}

fn parse_hermes_terminal_exit_code(text: &str) -> Option<i64> {
    if !text.to_ascii_lowercase().contains("terminal result") {
        return None;
    }
    for marker in ["- **exit_code:**", "**exit_code:**", "exit_code:"] {
        if let Some(pos) = text.find(marker) {
            let rest = &text[pos + marker.len()..];
            if let Some(code) = parse_signed_int_prefix(rest) {
                return Some(code);
            }
        }
    }
    None
}

fn parse_kimi_approval_action(text: &str) -> Option<String> {
    let trimmed = text.trim();
    let rest = trimmed.strip_prefix("Requesting approval to ")?;
    let action = rest.lines().next().unwrap_or("").trim().trim_end_matches('.');
    if action.is_empty() {
        None
    } else {
        Some(action.to_string())
    }
}

fn classify_opencode_error_kind(
    text: &str,
    obj: &serde_json::Map<String, Value>,
) -> Option<&'static str> {
    let status = obj.get("status").and_then(Value::as_str).unwrap_or("");
    let lower = text.to_ascii_lowercase();
    if lower.contains("provider.quota") || lower.contains("quota exceeded") {
        return Some("quota");
    }
    if lower.contains("rate-limit") || lower.contains("rate limit") || lower.contains("429") {
        return Some("rate_limit");
    }
    if status == "failed" && lower.contains("quota") {
        return Some("quota");
    }
    None
}

fn normalize_file_uri(raw: &str) -> String {
    let trimmed = raw.trim();
    let Some(stripped) = trimmed.strip_prefix("file://") else {
        return raw.to_string();
    };
    let decoded = percent_decode(stripped);
    let bytes = decoded.as_bytes();
    if bytes.len() >= 3
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && bytes[2] == b':'
    {
        decoded[1..].to_string()
    } else {
        decoded
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut idx = 0;
    while idx < bytes.len() {
        if bytes[idx] == b'%' && idx + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[idx + 1]), hex_val(bytes[idx + 2])) {
                out.push((hi << 4) | lo);
                idx += 3;
                continue;
            }
        }
        out.push(bytes[idx]);
        idx += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn normalize_kiro_uris_in_value(obj: &mut serde_json::Map<String, Value>) {
    let normalize_key = |target: &mut serde_json::Map<String, Value>, key: &str| {
        if let Some(Value::String(s)) = target.get(key) {
            if s.starts_with("file://") {
                target.insert(key.to_string(), json!(normalize_file_uri(s)));
            }
        }
    };

    for key in ["path", "uri"] {
        normalize_key(obj, key);
    }
    for array_key in ["locations", "content"] {
        if let Some(Value::Array(items)) = obj.get_mut(array_key) {
            for item in items {
                if let Some(item_obj) = item.as_object_mut() {
                    normalize_key(item_obj, "path");
                    normalize_key(item_obj, "uri");
                }
            }
        }
    }
    for nested_key in ["diff", "rawInput"] {
        if let Some(Value::Object(nested)) = obj.get_mut(nested_key) {
            normalize_key(nested, "path");
            normalize_key(nested, "file_path");
            normalize_key(nested, "uri");
        }
    }
}

fn normalize_cline_batch_result(obj: &mut serde_json::Map<String, Value>) {
    let raw_candidate = obj.get("result").or_else(|| obj.get("rawOutput")).cloned();
    let Some(candidate) = raw_candidate else {
        return;
    };
    let parsed = match candidate {
        Value::String(ref text) => serde_json::from_str::<Value>(text.trim()).ok(),
        other @ (Value::Array(_) | Value::Object(_)) => Some(other),
        _ => None,
    };
    if let Some(val) = parsed {
        let unpacked = val.get("result").cloned().unwrap_or(val);
        obj.insert("rawOutput".to_string(), unpacked);
    }
}

fn normalize_qwen_shell_result(obj: &mut serde_json::Map<String, Value>) {
    promote_snake_exit_code(obj);
    let shell_val = obj
        .get("shell_result")
        .or_else(|| obj.get("rawOutput"))
        .cloned();
    if let Some(Value::Object(shell)) = shell_val {
        if let Some(code) = shell
            .get("exit_code")
            .or_else(|| shell.get("exitCode"))
            .and_then(Value::as_i64)
        {
            set_exit_code_and_status(obj, code);
        }
        if obj.get("stdout").is_none() {
            if let Some(stdout) = shell.get("stdout").and_then(Value::as_str) {
                obj.insert("stdout".to_string(), json!(stdout));
            }
        }
        if obj.get("stderr").is_none() {
            if let Some(stderr) = shell.get("stderr").and_then(Value::as_str) {
                obj.insert("stderr".to_string(), json!(stderr));
            }
        }
    }
}

fn strip_omp_command_echo(obj: &mut serde_json::Map<String, Value>) {
    let strip_leading_cmd = |text: &str| -> Option<String> {
        let mut lines = text.lines();
        let first = lines.next()?;
        if !first.trim_start().starts_with("$ ") {
            return None;
        }
        let rest: Vec<&str> = lines.collect();
        Some(rest.join("\n"))
    };

    if let Some(Value::String(text)) = obj.get("text").cloned() {
        if let Some(cleaned) = strip_leading_cmd(&text) {
            obj.insert("text".to_string(), json!(cleaned));
        }
    }
    if let Some(Value::String(text)) = obj.get("rawOutput").cloned() {
        if let Some(cleaned) = strip_leading_cmd(&text) {
            obj.insert("rawOutput".to_string(), json!(cleaned));
        }
    }
    if let Some(Value::Object(content)) = obj.get_mut("content") {
        if let Some(Value::String(text)) = content.get("text").cloned() {
            if let Some(cleaned) = strip_leading_cmd(&text) {
                content.insert("text".to_string(), json!(cleaned));
            }
        }
    }
}

fn normalize_codebuddy_shell_output(obj: &mut serde_json::Map<String, Value>, text: &str) {
    if !text.contains("Exit Code:") && !text.contains("Stdout:") && !text.contains("Stderr:") {
        return;
    }

    let mut current_section: Option<&str> = None;
    let mut stdout_lines = Vec::new();
    let mut stderr_lines = Vec::new();
    let mut exit_code: Option<i64> = None;
    let mut signal: Option<String> = None;

    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Stdout:") {
            current_section = Some("stdout");
            let val = rest.trim_start();
            if !val.is_empty() {
                stdout_lines.push(val.to_string());
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Stderr:") {
            current_section = Some("stderr");
            let val = rest.trim_start();
            if !val.is_empty() {
                stderr_lines.push(val.to_string());
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Exit Code:") {
            current_section = None;
            exit_code = parse_signed_int_prefix(rest);
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Signal:") {
            current_section = None;
            let sig = rest.trim();
            if !sig.is_empty() && !sig.eq_ignore_ascii_case("none") && !sig.eq_ignore_ascii_case("null") {
                signal = Some(sig.to_string());
            }
            continue;
        }
        match current_section {
            Some("stdout") => stdout_lines.push(line.to_string()),
            Some("stderr") => stderr_lines.push(line.to_string()),
            _ => {}
        }
    }

    if !stdout_lines.is_empty() && obj.get("stdout").is_none() {
        obj.insert("stdout".to_string(), json!(stdout_lines.join("\n")));
    }
    if !stderr_lines.is_empty() && obj.get("stderr").is_none() {
        obj.insert("stderr".to_string(), json!(stderr_lines.join("\n")));
    }
    if let Some(code) = exit_code {
        set_exit_code_and_status(obj, code);
    }
    if let Some(sig) = signal {
        obj.insert("signal".to_string(), json!(sig));
        obj.insert("status".to_string(), json!("failed"));
    }
}
