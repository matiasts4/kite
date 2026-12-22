use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

pub const DEFAULT_VAD_SILENCE_DURATION_MS: u32 = 320;
pub const REALTIME_HEALTH_EVENT: &str = "voice:realtime-health";
pub const REALTIME_PING_INTERVAL_SECS: u64 = 20;
pub const MAX_ASR_HINTS: usize = 32;
pub const MAX_ASR_HINTS_CHARS: usize = 400;
const MAX_SINGLE_HINT_CHARS: usize = 40;
const ASR_HINTS_MARKER: &str = "VOCABULARIO ASR:";
const ASR_HINTS_PREFIX: &str = "VOCABULARIO ASR (términos del proyecto): ";

pub fn normalize_asr_hints(raw: Option<&[String]>) -> Vec<String> {
    let Some(items) = raw else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(items.len().min(MAX_ASR_HINTS));
    for item in items {
        let cleaned = item
            .chars()
            .filter(|c| !c.is_control())
            .collect::<String>()
            .trim()
            .to_string();
        if cleaned.is_empty() || cleaned.chars().count() > MAX_SINGLE_HINT_CHARS {
            continue;
        }
        let key = cleaned.to_lowercase();
        if seen.insert(key) {
            out.push(cleaned);
            if out.len() >= MAX_ASR_HINTS {
                break;
            }
        }
    }
    out
}

pub fn append_asr_hints_to_instructions(instructions: &str, hints: &[String]) -> String {
    if hints.is_empty()
        || instructions.contains(ASR_HINTS_MARKER)
        || instructions.contains("VOCABULARIO ASR (")
    {
        return instructions.to_string();
    }
    let prefix_chars = ASR_HINTS_PREFIX.chars().count();
    if prefix_chars >= MAX_ASR_HINTS_CHARS {
        return instructions.to_string();
    }
    let mut block = String::from(ASR_HINTS_PREFIX);
    let mut used_chars = prefix_chars;
    let mut added = 0usize;
    for hint in hints {
        let sep_chars = if added == 0 { 0 } else { 2 };
        let hint_chars = hint.chars().count();
        if used_chars + sep_chars + hint_chars > MAX_ASR_HINTS_CHARS {
            break;
        }
        if added > 0 {
            block.push_str(", ");
        }
        block.push_str(hint);
        used_chars += sep_chars + hint_chars;
        added += 1;
    }
    if added == 0 {
        return instructions.to_string();
    }
    if instructions.is_empty() {
        block
    } else {
        format!("{}\n\n{block}", instructions.trim_end())
    }
}

pub fn build_realtime_health_payload(
    session_id: u64,
    provider: &str,
    status: &str,
    detail: Option<&str>,
) -> Value {
    let at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    json!({
        "sessionId": session_id,
        "provider": provider,
        "status": status,
        "detail": detail,
        "atMs": at_ms
    })
}

pub fn emit_realtime_health(
    session_id: u64,
    provider: &str,
    status: &str,
    detail: Option<&str>,
) {
    if let Some(handle) = crate::get_app_handle() {
        let payload = build_realtime_health_payload(session_id, provider, status, detail);
        let _ = handle.emit(REALTIME_HEALTH_EVENT, &payload);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_vad_silence_is_320ms() {
        assert_eq!(DEFAULT_VAD_SILENCE_DURATION_MS, 320);
        assert_eq!(REALTIME_HEALTH_EVENT, "voice:realtime-health");
    }

    #[test]
    fn normalizes_strips_control_dedups_and_caps_hints() {
        assert!(normalize_asr_hints(None).is_empty());

        let mut raw = vec![
            "  Kite\nCode  ".to_string(),
            "kitecode".to_string(),
            "\r\n\t  ".to_string(),
            "Sesión".to_string(),
            "sesión".to_string(),
            "a".repeat(41),
            "b".repeat(40),
        ];
        for i in 0..40 {
            raw.push(format!("term_{i}"));
        }

        let normalized = normalize_asr_hints(Some(&raw));
        assert_eq!(normalized.len(), MAX_ASR_HINTS);
        assert_eq!(normalized[0], "KiteCode");
        assert_eq!(normalized[1], "Sesión");
        assert_eq!(normalized[2], "b".repeat(40));
        assert!(!normalized.iter().any(|h| h.chars().count() > 40));
        assert!(!normalized.iter().any(|h| h.contains('\n') || h.contains('\r')));
    }

    #[test]
    fn appends_hints_idempotently_and_respects_char_cap() {
        assert_eq!(append_asr_hints_to_instructions("Base", &[]), "Base");

        let existing = "Base\n\nVOCABULARIO ASR: kite, tauri";
        assert_eq!(
            append_asr_hints_to_instructions(existing, &["nuevo".to_string()]),
            existing
        );

        let hints = vec!["voice_realtime".to_string(), "RightDock".to_string()];
        let once = append_asr_hints_to_instructions("Base prompt.", &hints);
        assert!(once.starts_with("Base prompt.\n\nVOCABULARIO ASR (términos del proyecto): "));
        assert!(once.contains("voice_realtime, RightDock"));

        let twice = append_asr_hints_to_instructions(&once, &["extra".to_string()]);
        assert_eq!(twice, once);

        let many: Vec<String> = (0..32).map(|i| format!("componente_largo_{i:02}")).collect();
        let capped = append_asr_hints_to_instructions("Sys", &many);
        let appended = capped.strip_prefix("Sys\n\n").expect("appended block");
        assert!(appended.chars().count() <= MAX_ASR_HINTS_CHARS);
        assert!(appended.contains("componente_largo_00"));
        assert!(!appended.contains("componente_largo_31"));
    }

    #[test]
    fn builds_health_payload_with_expected_fields() {
        let payload = build_realtime_health_payload(42, "gemini_live", "connected", None);
        assert_eq!(payload["sessionId"], 42);
        assert_eq!(payload["provider"], "gemini_live");
        assert_eq!(payload["status"], "connected");
        assert!(payload["detail"].is_null());
        assert!(payload["atMs"].as_u64().unwrap_or(0) > 0);

        let err_payload = build_realtime_health_payload(7, "openai", "error", Some("ping_failed"));
        assert_eq!(err_payload["sessionId"], 7);
        assert_eq!(err_payload["detail"], "ping_failed");
    }
}
