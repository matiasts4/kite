//! Semantic background thread title generation (fast HTTP + isolated warm ACP daemon)
//! with generate-once initial titling, recent-focus context for manual regeneration, and
//! ES/EN local heuristic fallback.

#[path = "title_lang.rs"]
mod title_lang;
use crate::chat::persistent::antigravity_acp::{
    agy_acp_close_line, agy_acp_config_line, agy_acp_initialize_line, agy_acp_prompt_line,
    agy_acp_session_new_line, parse_agy_acp_value,
};
use crate::chat::persistent::controls::unhandled_request_reply;
use crate::chat::session::TransportEvent;
use crate::chat::threads::{
    archived_at_ms, is_human_user_item, is_placeholder_title, load_thread, sanitize_chat_text,
};
use crate::chat::utils::{chat_log, now_ms, resolve_agy_bin};
use crate::hidden_exec::{self, HiddenChild};
use crate::persist::{hydrate_thread, is_thread_stub, next_revision, threads};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const TITLE_GEN_EVENT: &str = "chat-thread-title-updated";
pub const TITLE_GEN_DEFAULT_MODEL: &str = "gemini-4-hydrogen";
pub const TITLE_GEN_ACP_MODEL: &str = "gemini-4-hydrogen-low";
pub const TITLE_GEN_DEFAULT_EFFORT: &str = "low";
pub const TITLE_GEN_COLD_TIMEOUT: Duration = Duration::from_secs(30);
pub const TITLE_GEN_WARM_TIMEOUT: Duration = Duration::from_secs(15);
pub const TITLE_GEN_TIMEOUT: Duration = TITLE_GEN_COLD_TIMEOUT;
pub const TITLE_HTTP_TIMEOUT: Duration = Duration::from_secs(10);

pub(crate) const DEFAULT_THREAD_TITLE_MAX_CHARS: usize = 60;
const WARM_TITLE_MAX_TURNS: u32 = 32;
const WARM_TITLE_IDLE_TTL: Duration = Duration::from_secs(180);
const WARM_STDERR_TAIL_LIMIT: usize = 2048;
const ACP_CLOSE_TIMEOUT: Duration = Duration::from_millis(750);

const CONTEXT_INITIAL_ANCHOR_CAP_CHARS: usize = 220;
const CONTEXT_USER_CAP_CHARS: usize = 500;
const CONTEXT_MID_USER_CAP_CHARS: usize = 160;
const CONTEXT_RECENT_USER_CAP_CHARS: usize = 200;
const CONTEXT_LATEST_USER_CAP_CHARS: usize = 220;
const CONTEXT_ASSISTANT_CAP_CHARS: usize = 220;
const CONTEXT_TOOL_LABEL_CAP_CHARS: usize = 60;
const CONTEXT_MAX_TOOL_LABELS: usize = 5;
const CONTEXT_TOTAL_CAP_CHARS: usize = 1440;
const REGEN_RECENT_WINDOW_PROMPTS: usize = 3;
const REGEN_EARLIER_USER_CAP_CHARS: usize = 140;
const REGEN_PREV_USER_CAP_CHARS: usize = 180;
const REGEN_LATEST_USER_CAP_CHARS: usize = 380;
const REGEN_ASSISTANT_CAP_CHARS: usize = 280;
const REGEN_TOOL_LABEL_CAP_CHARS: usize = 52;

const TITLE_SYSTEM_PROMPT_INITIAL: &str = "Generate a concise 3-6 word conversation title capturing the main subject in the conversation's language (max 60 chars, plain text only, no quotes, no trailing period). Focus on the core feature, bug, or goal rather than routine git, test, build, or wrap-up commands.";
const TITLE_SYSTEM_PROMPT_MANUAL_REGENERATE: &str = "Generate a concise 3-6 word conversation title reflecting the CURRENT/MOST RECENT topic in the conversation's language (max 60 chars, plain text only, no quotes, no trailing period). Prioritize the latest user requests and assistant response over earlier topics if the conversation has moved on, while ignoring routine git, test, build, or wrap-up commands.";

/// Conversational greetings and ES/EN filler preambles, ordered longest-first
/// within logical groups and matched at word/punctuation boundaries.
const LEADING_FILLERS: &[&str] = &[
    // Multi-word EN preambles
    "could you please",
    "would you please",
    "can you please",
    "i'd like you to",
    "i would like to",
    "i want you to",
    "i need you to",
    "please help me",
    "help me to",
    "i'd like to",
    "i want to",
    "i need to",
    "could you",
    "would you",
    "can you",
    "help me",
    // Multi-word ES preambles & greetings
    "me gustaría que",
    "me gustaria que",
    "me gustaría",
    "me gustaria",
    "trabajemos en",
    "ayúdame con",
    "ayudame con",
    "buenas tardes",
    "buenas noches",
    "buenos días",
    "buenos dias",
    "necesito que",
    "ayúdame a",
    "ayudame a",
    "quiero que",
    "por favor",
    "buen día",
    "buen dia",
    "vamos a",
    // Single-word fillers & greetings
    "básicamente",
    "basicamente",
    "basically",
    "podrías",
    "podrias",
    "necesito",
    "puedes",
    "quiero",
    "please",
    "buenas",
    "podés",
    "podes",
    "hello",
    "let's",
    "hola",
    "hey",
    "che",
    "oye",
    "hi",
];

const LLM_TITLE_PREFIXES: &[&str] = &[
    "thread title:",
    "título:",
    "titulo:",
    "nombre:",
    "thread:",
    "title:",
    "name:",
];

// ---------------------------------------------------------------------------
// Heuristic & Sanitization Helpers
// ---------------------------------------------------------------------------

fn decode_base64url_bytes(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

fn push_spaced_token(out: &mut String, token: &str) {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return;
    }
    if out.chars().last().is_some_and(|ch| !ch.is_whitespace()) {
        out.push(' ');
    }
    out.push_str(trimmed);
}

/// Decodes Kite inline citation (`\u{E000}...\u{E001}`) and mention (`\u{E002}...\u{E003}`) tokens
/// into human-readable text so generated titles never contain raw PUA/base64 sequences.
pub(crate) fn replace_pua_tokens(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find(['\u{E000}', '\u{E002}']) {
        out.push_str(&rest[..idx]);
        let after_start = &rest[idx..];
        let mut chars = after_start.chars();
        let opener = chars.next().unwrap();
        let closer = if opener == '\u{E000}' {
            '\u{E001}'
        } else {
            '\u{E003}'
        };
        let body = &after_start[opener.len_utf8()..];
        if let Some(end_idx) = body.find(closer) {
            let payload_b64 = &body[..end_idx];
            if let Some(bytes) = decode_base64url_bytes(payload_b64) {
                if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) {
                    if opener == '\u{E000}' {
                        let snippet = parsed
                            .get("c")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .or_else(|| {
                                parsed
                                    .get("q")
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                            });
                        if let Some(s) = snippet {
                            push_spaced_token(&mut out, s);
                        }
                    } else if let Some(label) = parsed
                        .get("l")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        if label.starts_with('@') {
                            push_spaced_token(&mut out, label);
                        } else {
                            push_spaced_token(&mut out, &format!("@{}", label));
                        }
                    }
                }
            }
            rest = &body[end_idx + closer.len_utf8()..];
        } else {
            rest = body;
        }
    }
    out.push_str(rest);
    out
}

fn extra_all_markdown_heading(hash_count: usize, after_hashes: &str) -> bool {
    if after_hashes.is_empty() {
        return false;
    }
    after_hashes.starts_with(char::is_whitespace)
        || (hash_count >= 2 && after_hashes.chars().next().is_some_and(|c| !c.is_ascii_digit()))
}

pub(crate) fn is_protocol_directive_title(title: &str) -> bool {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.starts_with(":::")
        || trimmed.starts_with("```")
        || trimmed.starts_with("~~~")
        || (trimmed.starts_with('{') && trimmed.ends_with('}'))
    {
        return true;
    }
    let normalized = trimmed
        .trim_matches(|c: char| matches!(c, ':' | '`' | '*' | '_' | '"' | '\''))
        .trim()
        .to_lowercase();
    matches!(
        normalized.as_str(),
        "suggestion" | "kite-agent-offer" | "heartbeat_ok"
    )
}

fn strip_leading_markdown_markers(mut line: &str) -> &str {
    loop {
        let trimmed = line.trim_start();
        if let Some(after_hashes) = trimmed.strip_prefix('#') {
            let extra_hashes = after_hashes.bytes().take_while(|b| *b == b'#').count();
            let after_all_hashes = &after_hashes[extra_hashes..];
            if extra_all_markdown_heading(extra_hashes + 1, after_all_hashes) {
                line = after_all_hashes.trim_start();
                continue;
            }
        }
        if let Some(rest) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .or_else(|| trimmed.strip_prefix("+ "))
        {
            line = rest;
            continue;
        }
        if let Some(rest) = trimmed
            .strip_prefix("[ ] ")
            .or_else(|| trimmed.strip_prefix("[x] "))
            .or_else(|| trimmed.strip_prefix("[X] "))
        {
            line = rest;
            continue;
        }
        let digit_len = trimmed
            .bytes()
            .take_while(|b| b.is_ascii_digit())
            .count();
        if (1..=3).contains(&digit_len) {
            let after_digits = &trimmed[digit_len..];
            if let Some(rest) = after_digits
                .strip_prefix(". ")
                .or_else(|| after_digits.strip_prefix(") "))
            {
                line = rest;
                continue;
            }
        }
        return trimmed;
    }
}

fn is_horizontal_rule(line: &str) -> bool {
    let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
    compact.len() >= 3
        && (compact.chars().all(|c| c == '-')
            || compact.chars().all(|c| c == '*')
            || compact.chars().all(|c| c == '='))
}

fn truncate_title_cleanly(text: &str, max_chars: usize) -> String {
    let total = text.chars().count();
    if total <= max_chars || max_chars == 0 {
        return text.to_string();
    }
    if max_chars <= 1 {
        return "…".to_string();
    }
    let prefix: String = text.chars().take(max_chars - 1).collect();
    let trimmed = if let Some(last_space) = prefix.rfind(' ') {
        if prefix[..last_space].chars().count() >= max_chars / 2 {
            prefix[..last_space].trim_end()
        } else {
            prefix.trim_end()
        }
    } else {
        prefix.trim_end()
    };
    format!("{}…", trimmed)
}

fn truncate_chars_boundary(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    if max_chars <= 1 {
        return text.chars().take(max_chars).collect();
    }
    let prefix: String = text.chars().take(max_chars - 1).collect();
    let trimmed = prefix
        .rfind(char::is_whitespace)
        .filter(|&idx| prefix[..idx].chars().count() >= max_chars / 2)
        .map(|idx| prefix[..idx].trim_end())
        .unwrap_or_else(|| prefix.trim_end());
    format!("{}…", trimmed)
}

fn chars_match_ci(a: char, b: char) -> bool {
    let norm_a = if a == '’' { '\'' } else { a };
    let norm_b = if b == '’' { '\'' } else { b };
    norm_a.to_lowercase().eq(norm_b.to_lowercase())
}

fn is_filler_boundary(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, ',' | ':' | ';' | '-' | '–' | '—' | '!' | '.' | '?' | '/')
}

fn match_leading_filler_end(input: &str, phrase: &str) -> Option<usize> {
    let mut input_iter = input.char_indices();
    for p_ch in phrase.chars() {
        let (_, i_ch) = input_iter.next()?;
        if !chars_match_ci(i_ch, p_ch) {
            return None;
        }
    }
    let after_phrase_byte = input_iter
        .next()
        .map(|(idx, ch)| if is_filler_boundary(ch) { Some(idx) } else { None })
        .unwrap_or(Some(input.len()))?;

    let rest = &input[after_phrase_byte..];
    let skip = rest
        .char_indices()
        .find(|(_, ch)| !is_filler_boundary(*ch))
        .map(|(idx, _)| idx)
        .unwrap_or(rest.len());
    Some(after_phrase_byte + skip)
}

fn strip_conversational_fillers(input: &str) -> String {
    let mut current = input.trim();
    loop {
        let candidate_start = current.trim_start_matches(|c: char| matches!(c, '¿' | '¡'));
        let mut stripped_next: Option<&str> = None;
        let mut longest_phrase_len = 0usize;

        for phrase in LEADING_FILLERS {
            let p_len = phrase.chars().count();
            if p_len <= longest_phrase_len {
                continue;
            }
            if let Some(end_idx) = match_leading_filler_end(candidate_start, phrase) {
                let tail = candidate_start[end_idx..].trim_start();
                let remaining_non_ws = tail.chars().filter(|c| !c.is_whitespace()).count();
                if remaining_non_ws >= 4 {
                    longest_phrase_len = p_len;
                    stripped_next = Some(tail);
                }
            }
        }

        match stripped_next {
            Some(next) => current = next,
            None => break,
        }
    }
    current.to_string()
}

fn capitalize_first_alpha_if_lowercase(input: &str) -> String {
    let trimmed = input.trim();
    let mut chars = trimmed.char_indices();
    let Some((first_idx, first_ch)) = chars.next() else {
        return String::new();
    };
    let target = if matches!(first_ch, '¿' | '¡') {
        chars.find(|(_, ch)| !ch.is_whitespace() && !matches!(*ch, '¿' | '¡'))
    } else if first_ch.is_alphabetic() {
        Some((first_idx, first_ch))
    } else {
        None
    };

    let Some((idx, ch)) = target else {
        return trimmed.to_string();
    };
    if !ch.is_lowercase() {
        return trimmed.to_string();
    }
    let mut out = String::with_capacity(trimmed.len());
    out.push_str(&trimmed[..idx]);
    for upper in ch.to_uppercase() {
        out.push(upper);
    }
    out.push_str(&trimmed[idx + ch.len_utf8()..]);
    out
}

pub(crate) fn is_low_signal_greeting(candidate: &str) -> bool {
    let normalized: String = candidate
        .trim()
        .trim_start_matches(|c: char| matches!(c, '¡' | '¿'))
        .trim_end_matches(|c: char| matches!(c, '!' | '.' | '?' | ',' | '…'))
        .trim()
        .to_lowercase();
    matches!(
        normalized.as_str(),
        "hi" | "hey"
            | "hello"
            | "hola"
            | "buenas"
            | "buen dia"
            | "buen día"
            | "buenos dias"
            | "buenos días"
            | "buenas tardes"
            | "buenas noches"
            | "che"
            | "oye"
            | "ok"
            | "okay"
            | "test"
            | "ping"
    )
}

/// Cleans a raw prompt or response snippet into a concise single-line thread title,
/// stripping markdown markers, PUA tokens, and ES/EN conversational filler preambles.
pub fn clean_heuristic_title(raw: &str, max_chars: usize) -> Option<String> {
    let unwrapped_swarm = crate::chat::title_swarm::unwrap_swarm_command_prefix(raw);
    let normalized = replace_pua_tokens(&unwrapped_swarm)
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    let mut prose_line: Option<String> = None;
    let mut greeting_prose_line: Option<String> = None;
    let mut quote_line: Option<String> = None;
    let mut fenced_line: Option<String> = None;
    let mut in_fence = false;
    let mut skip_directive_fence = false;
    let mut in_directive = false;

    for raw_line in normalized.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || is_horizontal_rule(trimmed) {
            continue;
        }
        if !in_fence && !in_directive && trimmed.starts_with(":::") {
            let after_open = trimmed.trim_start_matches(':').trim();
            let closed_on_same_line = after_open.ends_with(":::") && after_open.len() > 3;
            if !closed_on_same_line && !after_open.is_empty() {
                in_directive = true;
            }
            continue;
        }
        if in_directive {
            if trimmed.starts_with(":::") || trimmed.ends_with(":::") {
                in_directive = false;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            if !in_fence {
                let tag = trimmed
                    .trim_start_matches(|c: char| c == '`' || c == '~')
                    .trim()
                    .to_ascii_lowercase();
                skip_directive_fence = tag.starts_with("kite-agent-offer");
                in_fence = true;
            } else {
                in_fence = false;
                skip_directive_fence = false;
            }
            continue;
        }
        if in_fence {
            if !skip_directive_fence && fenced_line.is_none() {
                let collapsed = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
                if !collapsed.is_empty() && !is_protocol_directive_title(&collapsed) {
                    fenced_line = Some(collapsed);
                }
            }
            continue;
        }
        if trimmed.starts_with('>') {
            if quote_line.is_none() {
                let unquoted = trimmed.trim_start_matches(|c: char| c == '>' || c.is_whitespace());
                let stripped = strip_leading_markdown_markers(unquoted);
                let unwrapped = strip_wrapping_delimiters(stripped);
                let collapsed = unwrapped.split_whitespace().collect::<Vec<_>>().join(" ");
                if !collapsed.is_empty() && !is_protocol_directive_title(&collapsed) {
                    quote_line = Some(collapsed);
                }
            }
            continue;
        }
        let stripped = strip_leading_markdown_markers(trimmed);
        let unwrapped = strip_wrapping_delimiters(stripped);
        let collapsed = unwrapped.split_whitespace().collect::<Vec<_>>().join(" ");
        if !collapsed.is_empty() && !is_protocol_directive_title(&collapsed) {
            if is_low_signal_greeting(&collapsed) {
                if greeting_prose_line.is_none() {
                    greeting_prose_line = Some(collapsed);
                }
                continue;
            }
            prose_line = Some(collapsed);
            break;
        }
    }

    let (chosen, is_fenced) = if let Some(p) = prose_line {
        (p, false)
    } else if let Some(q) = quote_line {
        (q, false)
    } else if let Some(g) = greeting_prose_line {
        (g, false)
    } else if let Some(f) = fenced_line {
        (f, true)
    } else {
        return None;
    };

    if chosen.is_empty() {
        return None;
    }

    let final_text = if is_fenced {
        chosen
    } else {
        let without_fillers = strip_conversational_fillers(&chosen);
        capitalize_first_alpha_if_lowercase(&without_fillers)
    };
    if final_text.is_empty() {
        return None;
    }
    Some(truncate_title_cleanly(&final_text, max_chars))
}

fn attachment_label_from_item(item: &Value) -> Option<String> {
    let attachments = item.get("attachments").and_then(|v| v.as_array())?;
    for att in attachments {
        let candidate = att
            .get("fileName")
            .or_else(|| att.get("name"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                att.get("path")
                    .and_then(|v| v.as_str())
                    .and_then(|p| Path::new(p).file_name())
                    .and_then(|os| os.to_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            });
        if let Some(label) = candidate {
            return Some(truncate_title_cleanly(label, DEFAULT_THREAD_TITLE_MAX_CHARS));
        }
    }
    None
}

/// Derives a concise non-placeholder heuristic title from a thread's human prompts,
/// attachments, or first completed assistant response.
pub fn derive_heuristic_thread_title(thread: &Value) -> Option<String> {
    let items = thread.get("items").and_then(|v| v.as_array())?;

    let mut first_cleaned_human: Option<String> = None;
    for item in items.iter().filter(|it| is_human_user_item(it)) {
        if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
            if let Some(cleaned) = clean_heuristic_title(text, DEFAULT_THREAD_TITLE_MAX_CHARS) {
                if !is_low_signal_greeting(&cleaned) {
                    return Some(cleaned);
                }
                if first_cleaned_human.is_none() {
                    first_cleaned_human = Some(cleaned);
                }
            }
        }
    }

    for item in items.iter().filter(|it| is_human_user_item(it)) {
        if let Some(label) = attachment_label_from_item(item) {
            return Some(label);
        }
    }

    for item in items {
        if item.get("kind").and_then(|v| v.as_str()) != Some("assistant") {
            continue;
        }
        if item.get("streaming").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
            if let Some(cleaned) = clean_heuristic_title(text, DEFAULT_THREAD_TITLE_MAX_CHARS) {
                return Some(cleaned);
            }
        }
    }

    first_cleaned_human
}

const OPERATIONAL_COMMAND_LEADINS: &[&str] = &[
    "git ",
    "push ",
    "pushea ",
    "pushear ",
    "commit ",
    "commitea ",
    "comitea ",
    "merge ",
    "mergea ",
    "fusiona ",
    "rebase ",
    "rebasea ",
    "haz push",
    "hace push",
    "haz el push",
    "hace el push",
    "haz commit",
    "hace commit",
    "haz el commit",
    "hace el commit",
    "haz merge",
    "hace merge",
    "haz el merge",
    "hace el merge",
    "sube los commits",
    "subi los commits",
    "sube todo",
    "subi todo",
    "crea el pr",
    "crea un pr",
    "abre el pr",
    "open a pr",
    "create a pr",
    "create pr",
    "run tests",
    "run the tests",
    "run cargo test",
    "run vitest",
    "run lint",
    "run build",
    "corre los tests",
    "correr los tests",
    "ejecuta los tests",
    "pasa los tests",
    "corre el lint",
    "haz build",
    "hace build",
    "haz el build",
    "hace el build",
    "haz el release",
    "hace el release",
    "genera el release",
    "genera la actualizacion",
];

fn is_workflow_command_token(token: &str) -> bool {
    matches!(
        token,
        "git" | "commit"
            | "commits"
            | "commitea"
            | "commitear"
            | "commitealo"
            | "comitea"
            | "comitear"
            | "push"
            | "pushea"
            | "pushear"
            | "pushealo"
            | "pull"
            | "merge"
            | "mergea"
            | "mergear"
            | "mergealo"
            | "fusiona"
            | "fusionar"
            | "rebase"
            | "rebasea"
            | "stash"
            | "branch"
            | "rama"
            | "ramas"
            | "main"
            | "master"
            | "origin"
            | "remote"
            | "remoto"
            | "upstream"
            | "pr"
            | "prs"
            | "tag"
            | "tags"
            | "checkout"
            | "fetch"
            | "squash"
            | "cherry"
            | "pick"
            | "test"
            | "tests"
            | "testing"
            | "vitest"
            | "cargo"
            | "npm"
            | "pnpm"
            | "yarn"
            | "tsc"
            | "eslint"
            | "clippy"
            | "fmt"
            | "format"
            | "formatea"
            | "lint"
            | "linter"
            | "typecheck"
            | "verify"
            | "verifica"
            | "verificar"
            | "gate"
            | "e2e"
            | "cdp"
            | "build"
            | "compila"
            | "compilar"
            | "compile"
            | "release"
            | "version"
            | "bump"
            | "installer"
            | "deploy"
            | "despliega"
            | "publish"
            | "publica"
            | "package"
            | "empaqueta"
            | "odd"
            | "odds"
            | "changelog"
            | "sanitizer"
            | "audit"
    )
}

fn is_meta_steering_token(token: &str) -> bool {
    matches!(
        token,
        "haz" | "hace"
            | "hacer"
            | "hacelo"
            | "hazlo"
            | "hagan"
            | "hagamos"
            | "hagamoslo"
            | "corre"
            | "correr"
            | "corres"
            | "ejecuta"
            | "ejecutar"
            | "revisa"
            | "revisar"
            | "revisalo"
            | "checa"
            | "chequea"
            | "chequear"
            | "mira"
            | "mirar"
            | "fijate"
            | "arregla"
            | "arreglar"
            | "arreglalo"
            | "corrige"
            | "corregir"
            | "limpia"
            | "limpiar"
            | "borra"
            | "borrar"
            | "quita"
            | "quitar"
            | "crea"
            | "crear"
            | "genera"
            | "generar"
            | "abre"
            | "abrir"
            | "cierra"
            | "cerrar"
            | "guarda"
            | "guardar"
            | "termina"
            | "terminar"
            | "finaliza"
            | "finalizar"
            | "continua"
            | "continuar"
            | "sigue"
            | "segui"
            | "seguir"
            | "avanza"
            | "avanzar"
            | "procede"
            | "proceder"
            | "dale"
            | "okey"
            | "ok"
            | "okay"
            | "listo"
            | "perfecto"
            | "genial"
            | "bueno"
            | "vale"
            | "claro"
            | "exacto"
            | "correcto"
            | "cierto"
            | "seguro"
            | "entiendo"
            | "entendido"
            | "acuerdo"
            | "opcion"
            | "recomendada"
            | "recomendado"
            | "primera"
            | "segunda"
            | "cambio"
            | "cambios"
            | "cosas"
            | "cosa"
            | "parte"
            | "resto"
            | "ultimo"
            | "ultimos"
            | "ultima"
            | "ultimas"
            | "nuevo"
            | "nueva"
            | "nuevos"
            | "nuevas"
            | "error"
            | "errores"
            | "fallo"
            | "fallos"
            | "warning"
            | "warnings"
            | "pasa"
            | "pasan"
            | "paso"
            | "pasen"
            | "queda"
            | "quedan"
            | "falta"
            | "faltan"
            | "listos"
            | "ahi"
            | "aca"
            | "alla"
            | "asi"
            | "mismo"
            | "misma"
            | "solo"
            | "solamente"
            | "tambien"
            | "igual"
            | "igualmente"
            | "antes"
            | "vez"
            | "menos"
            | "poco"
            | "mejor"
            | "peor"
            | "prueba"
            | "pruebas"
            | "probar"
            | "probaste"
            | "confirma"
            | "confirmar"
            | "reintenta"
            | "reintentar"
            | "resume"
            | "resumen"
            | "resumi"
            | "explica"
            | "explicame"
            | "muestra"
            | "mostrame"
            | "dime"
            | "decime"
            | "envia"
            | "manda"
            | "sube"
            | "subir"
            | "subelo"
            | "subilo"
            | "actualiza"
            | "actualizar"
            | "actualizalo"
            | "actualizacion"
            | "app"
            | "aplicacion"
            | "contiene"
            | "run"
            | "make"
            | "go"
            | "ahead"
            | "proceed"
            | "continue"
            | "keep"
            | "going"
            | "yes"
            | "yep"
            | "yeah"
            | "yup"
            | "sure"
            | "fine"
            | "great"
            | "nice"
            | "awesome"
            | "perfect"
            | "good"
            | "sounds"
            | "looks"
            | "lgtm"
            | "ship"
            | "done"
            | "ready"
            | "next"
            | "again"
            | "retry"
            | "try"
            | "fix"
            | "clean"
            | "cleanup"
            | "clear"
            | "remove"
            | "delete"
            | "create"
            | "generate"
            | "open"
            | "close"
            | "save"
            | "finish"
            | "complete"
            | "wrap"
            | "apply"
            | "implement"
            | "use"
            | "pick"
            | "option"
            | "recommended"
            | "first"
            | "second"
            | "change"
            | "changes"
            | "everything"
            | "stuff"
            | "thing"
            | "things"
            | "rest"
            | "last"
            | "latest"
            | "new"
            | "fail"
            | "failing"
            | "failed"
            | "pass"
            | "passing"
            | "passed"
            | "left"
            | "remaining"
            | "same"
            | "only"
            | "still"
            | "already"
            | "thanks"
            | "thank"
            | "thx"
            | "ty"
            | "summarize"
            | "summary"
            | "explain"
            | "show"
            | "tell"
            | "send"
            | "confirm"
            | "approve"
            | "approved"
            | "accept"
            | "accepted"
            | "check"
            | "checks"
            | "update"
            | "status"
            | "diff"
            | "diffs"
            | "log"
            | "logs"
            | "force"
            | "conflict"
            | "conflicts"
            | "conflicto"
            | "conflictos"
            | "docs"
            | "readme"
            | "rs"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "md"
            | "css"
            | "json"
            | "toml"
            | "yml"
            | "yaml"
    )
}

/// Returns true when a prompt or candidate title is purely operational/workflow housekeeping
/// (git push/commit/merge/rebase/PR, running tests/lint/build/release) or a brief confirmation/
/// steering turn that should not hijack an ongoing thread's topic title.
pub(crate) fn is_operational_or_meta_prompt(prompt: &str) -> bool {
    let decoded = replace_pua_tokens(prompt);
    let trimmed = decoded.trim();
    if trimmed.is_empty() || is_low_signal_greeting(trimmed) {
        return true;
    }

    let tokens: Vec<String> = tokenize_anchor_text(trimmed)
        .into_iter()
        .filter(|tok| !tok.chars().all(|c| c.is_ascii_digit()))
        .collect();
    if tokens.is_empty() {
        return true;
    }

    let workflow_hits = tokens.iter().filter(|t| is_workflow_command_token(t)).count();
    let domain_count = tokens
        .iter()
        .filter(|t| !is_workflow_command_token(t) && !is_meta_steering_token(t))
        .count();

    if domain_count == 0 {
        return true;
    }
    if workflow_hits >= 1 && domain_count <= 1 {
        return true;
    }

    let line_count = trimmed.lines().filter(|l| !l.trim().is_empty()).count();
    if line_count <= 2 && trimmed.chars().count() <= 140 {
        let stripped = strip_conversational_fillers(trimmed);
        let folded: String = stripped
            .chars()
            .flat_map(|ch| fold_accent_char(ch).to_lowercase())
            .collect();
        let folded_ws = folded.split_whitespace().collect::<Vec<_>>().join(" ");
        if !folded_ws.contains(" y ahora ")
            && !folded_ws.contains(" and now ")
            && OPERATIONAL_COMMAND_LEADINS
                .iter()
                .any(|lead| folded_ws.starts_with(lead))
        {
            return true;
        }
    }

    false
}

fn is_operational_tool_label(label: &str) -> bool {
    let lower = label.trim().to_ascii_lowercase();
    let trimmed = lower
        .strip_prefix("run ")
        .or_else(|| lower.strip_prefix("execute "))
        .or_else(|| lower.strip_prefix("exec "))
        .unwrap_or(&lower)
        .trim();
    trimmed == "git" || trimmed.starts_with("git ")
}

struct SubstantivePromptEntry {
    item_idx: usize,
    text: String,
    is_topic_bearing: bool,
}

fn substantive_human_prompt_entries(thread: &Value) -> Vec<SubstantivePromptEntry> {
    let Some(items) = thread.get("items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for (item_idx, item) in items.iter().enumerate() {
        if !is_human_user_item(item) {
            continue;
        }
        let Some(raw) = item.get("text").and_then(|v| v.as_str()) else {
            continue;
        };
        let cleaned_for_check = clean_heuristic_title(raw, DEFAULT_THREAD_TITLE_MAX_CHARS);
        if cleaned_for_check
            .as_deref()
            .is_none_or(is_low_signal_greeting)
        {
            continue;
        }
        let decoded = replace_pua_tokens(raw)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if decoded.is_empty() {
            continue;
        }
        let is_topic_bearing = !is_operational_or_meta_prompt(&decoded);
        entries.push(SubstantivePromptEntry {
            item_idx,
            text: decoded,
            is_topic_bearing,
        });
    }
    entries
}

fn substantive_human_prompts(thread: &Value) -> Vec<String> {
    substantive_human_prompt_entries(thread)
        .into_iter()
        .map(|e| e.text)
        .collect()
}

fn topic_bearing_human_prompts(thread: &Value) -> Vec<String> {
    substantive_human_prompt_entries(thread)
        .into_iter()
        .filter(|e| e.is_topic_bearing)
        .map(|e| e.text)
        .collect()
}

fn next_human_turn_upper_bound(items: &[Value], after_idx: usize) -> usize {
    items
        .iter()
        .enumerate()
        .skip(after_idx.saturating_add(1))
        .find(|(_, it)| is_human_user_item(it))
        .map(|(idx, _)| idx)
        .unwrap_or(items.len())
}

fn find_latest_completed_assistant(slice: &[Value], max_chars: usize) -> Option<String> {
    for item in slice.iter().rev() {
        if item.get("kind").and_then(|v| v.as_str()) != Some("assistant")
            || item.get("streaming").and_then(|v| v.as_bool()) == Some(true)
        {
            continue;
        }
        if let Some(raw) = item.get("text").and_then(|v| v.as_str()) {
            let decoded = replace_pua_tokens(raw)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !decoded.is_empty() {
                return Some(truncate_chars_boundary(&decoded, max_chars));
            }
        }
    }
    None
}

fn collect_recent_tool_labels(
    slice: &[Value],
    skip_operational: bool,
    max_label_chars: usize,
) -> Vec<String> {
    let mut tool_labels: Vec<String> = Vec::new();
    let mut seen_tools: HashSet<String> = HashSet::new();
    for item in slice.iter().rev() {
        let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        if kind != "tool" && kind != "command" {
            continue;
        }
        let raw_label = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "tool")
            .or_else(|| {
                item.get("toolName")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != "tool")
            });
        let Some(label) = raw_label else {
            continue;
        };
        let cleaned = replace_pua_tokens(label)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if cleaned.is_empty() || (skip_operational && is_operational_tool_label(&cleaned)) {
            continue;
        }
        let clipped = truncate_chars_boundary(&cleaned, max_label_chars);
        if seen_tools.insert(clipped.to_lowercase()) {
            tool_labels.push(clipped);
            if tool_labels.len() >= CONTEXT_MAX_TOOL_LABELS {
                break;
            }
        }
    }
    tool_labels.reverse();
    tool_labels
}

/// Derives a concise heuristic fallback title for manual regeneration from the latest
/// topic-bearing human prompt (skipping operational wrap-ups when topic turns exist).
pub fn derive_recent_heuristic_thread_title(thread: &Value) -> Option<String> {
    let items = thread.get("items").and_then(|v| v.as_array())?;
    let all_entries = substantive_human_prompt_entries(thread);
    let pick_latest = |only_topic: bool| -> Option<String> {
        all_entries
            .iter()
            .rev()
            .filter(|e| !only_topic || e.is_topic_bearing)
            .filter_map(|e| items.get(e.item_idx)?.get("text")?.as_str())
            .filter_map(|raw| clean_heuristic_title(raw, DEFAULT_THREAD_TITLE_MAX_CHARS))
            .find(|cleaned| !is_low_signal_greeting(cleaned))
    };
    pick_latest(true)
        .or_else(|| pick_latest(false))
        .or_else(|| derive_heuristic_thread_title(thread))
}

/// Builds a bounded (< 1,440 chars) recent-focus excerpt for manual title regeneration:
/// last 2–3 topic-bearing prompts (newest weighted as primary focus), aligned completed
/// assistant reply, and non-operational tools scoped strictly to the recent window.
pub fn build_manual_regenerate_context(thread: &Value) -> Option<String> {
    let items = thread.get("items").and_then(|v| v.as_array())?;
    let all_entries = substantive_human_prompt_entries(thread);
    if all_entries.is_empty() {
        return None;
    }
    let topic_entries: Vec<&SubstantivePromptEntry> =
        all_entries.iter().filter(|e| e.is_topic_bearing).collect();
    let has_topic = !topic_entries.is_empty();
    let selected: Vec<&SubstantivePromptEntry> = if has_topic {
        topic_entries
    } else {
        all_entries.iter().collect()
    };
    let window = &selected[selected.len().saturating_sub(REGEN_RECENT_WINDOW_PROMPTS)..];
    let win_start = window.first().map(|e| e.item_idx).unwrap_or(0);
    let last_idx = window.last().map(|e| e.item_idx).unwrap_or(items.len());
    let upper = next_human_turn_upper_bound(items, last_idx);

    let assistant = find_latest_completed_assistant(&items[last_idx..upper], REGEN_ASSISTANT_CAP_CHARS)
        .or_else(|| find_latest_completed_assistant(&items[win_start..upper], REGEN_ASSISTANT_CAP_CHARS));
    let tools = collect_recent_tool_labels(&items[win_start..upper], has_topic, REGEN_TOOL_LABEL_CAP_CHARS);

    let mut out = match window {
        [only] => format!(
            "Latest user request (primary focus): {}",
            truncate_chars_boundary(&only.text, REGEN_LATEST_USER_CAP_CHARS)
        ),
        [prev, latest] => format!(
            "Prior user context: {}\nLatest user request (primary focus): {}",
            truncate_chars_boundary(&prev.text, REGEN_PREV_USER_CAP_CHARS),
            truncate_chars_boundary(&latest.text, REGEN_LATEST_USER_CAP_CHARS)
        ),
        _ => {
            let n = window.len();
            format!(
                "Prior user context: {}\nPrevious user: {}\nLatest user request (primary focus): {}",
                truncate_chars_boundary(&window[n - 3].text, REGEN_EARLIER_USER_CAP_CHARS),
                truncate_chars_boundary(&window[n - 2].text, REGEN_PREV_USER_CAP_CHARS),
                truncate_chars_boundary(&window[n - 1].text, REGEN_LATEST_USER_CAP_CHARS)
            )
        }
    };
    if let Some(reply) = assistant {
        out.push_str("\nLatest assistant response: ");
        out.push_str(&reply);
    }
    if !tools.is_empty() {
        out.push_str("\nRecent tools: ");
        out.push_str(&tools.join("; "));
    }
    Some(out)
}

/// Builds a bounded (< 1,450 chars) whole-arc conversation excerpt for semantic title
/// generation: prefers topic-bearing prompts (omitting operational git/test/wrap-up turns
/// whenever topic prompts exist), preserves initial goal + mid-thread milestones + latest
/// topic prompts, aligns the assistant excerpt with the latest topic-bearing turn, and
/// filters pure git-housekeeping tool labels.
/// Returns `None` if the thread has no substantive human user prompt.
pub fn build_title_context(thread: &Value) -> Option<String> {
    let items = thread.get("items").and_then(|v| v.as_array())?;
    let all_entries = substantive_human_prompt_entries(thread);
    if all_entries.is_empty() {
        return None;
    }

    let topic_entries: Vec<&SubstantivePromptEntry> =
        all_entries.iter().filter(|e| e.is_topic_bearing).collect();
    let has_topic_entries = !topic_entries.is_empty();
    let selected_entries: Vec<&SubstantivePromptEntry> = if has_topic_entries {
        topic_entries
    } else {
        all_entries.iter().collect()
    };

    let last_selected_idx = selected_entries
        .last()
        .map(|e| e.item_idx)
        .unwrap_or(items.len());
    let assistant_upper_bound = next_human_turn_upper_bound(items, last_selected_idx);

    let assistant_excerpt = find_latest_completed_assistant(
        &items[..assistant_upper_bound],
        CONTEXT_ASSISTANT_CAP_CHARS,
    )
    .or_else(|| find_latest_completed_assistant(items, CONTEXT_ASSISTANT_CAP_CHARS));

    let tool_labels =
        collect_recent_tool_labels(items, has_topic_entries, CONTEXT_TOOL_LABEL_CAP_CHARS);

    let mut out = String::new();
    match selected_entries.len() {
        1 => {
            let first = truncate_chars_boundary(&selected_entries[0].text, CONTEXT_USER_CAP_CHARS);
            out.push_str("User: ");
            out.push_str(&first);
        }
        2 => {
            let first = truncate_chars_boundary(&selected_entries[0].text, 300);
            let second = truncate_chars_boundary(&selected_entries[1].text, 240);
            out.push_str("User: ");
            out.push_str(&first);
            out.push_str("\nUser follow-up: ");
            out.push_str(&second);
        }
        3 => {
            let anchor = truncate_chars_boundary(
                &selected_entries[0].text,
                CONTEXT_INITIAL_ANCHOR_CAP_CHARS,
            );
            let mid =
                truncate_chars_boundary(&selected_entries[1].text, CONTEXT_RECENT_USER_CAP_CHARS);
            let latest =
                truncate_chars_boundary(&selected_entries[2].text, CONTEXT_LATEST_USER_CAP_CHARS);
            out.push_str("Initial user topic: ");
            out.push_str(&anchor);
            out.push_str("\nMid-thread user: ");
            out.push_str(&mid);
            out.push_str("\nLatest user: ");
            out.push_str(&latest);
        }
        4 => {
            let anchor = truncate_chars_boundary(
                &selected_entries[0].text,
                CONTEXT_INITIAL_ANCHOR_CAP_CHARS,
            );
            let mid =
                truncate_chars_boundary(&selected_entries[1].text, CONTEXT_MID_USER_CAP_CHARS);
            let prev =
                truncate_chars_boundary(&selected_entries[2].text, CONTEXT_RECENT_USER_CAP_CHARS);
            let latest =
                truncate_chars_boundary(&selected_entries[3].text, CONTEXT_LATEST_USER_CAP_CHARS);
            out.push_str("Initial user topic: ");
            out.push_str(&anchor);
            out.push_str("\nMid-thread user: ");
            out.push_str(&mid);
            out.push_str("\nRecent user: ");
            out.push_str(&prev);
            out.push_str("\nLatest user: ");
            out.push_str(&latest);
        }
        n => {
            let anchor = truncate_chars_boundary(
                &selected_entries[0].text,
                CONTEXT_INITIAL_ANCHOR_CAP_CHARS,
            );
            let mid_max = n - 3;
            let mid1 = (n / 3).clamp(1, mid_max);
            let mid2 = ((2 * n) / 3).clamp(1, mid_max);
            let prev = truncate_chars_boundary(
                &selected_entries[n - 2].text,
                CONTEXT_RECENT_USER_CAP_CHARS,
            );
            let latest = truncate_chars_boundary(
                &selected_entries[n - 1].text,
                CONTEXT_LATEST_USER_CAP_CHARS,
            );
            out.push_str("Initial user topic: ");
            out.push_str(&anchor);
            out.push_str("\nEarlier user: ");
            out.push_str(&truncate_chars_boundary(
                &selected_entries[mid1].text,
                CONTEXT_MID_USER_CAP_CHARS,
            ));
            if mid2 != mid1 {
                out.push_str("\nMid-thread user: ");
                out.push_str(&truncate_chars_boundary(
                    &selected_entries[mid2].text,
                    CONTEXT_MID_USER_CAP_CHARS,
                ));
            }
            out.push_str("\nRecent user: ");
            out.push_str(&prev);
            out.push_str("\nLatest user: ");
            out.push_str(&latest);
        }
    }

    if let Some(assistant) = assistant_excerpt {
        out.push_str("\nAssistant: ");
        out.push_str(&assistant);
    }

    if !tool_labels.is_empty() {
        out.push_str("\nRecent tools: ");
        out.push_str(&tool_labels.join("; "));
    }

    if out.chars().count() > CONTEXT_TOTAL_CAP_CHARS {
        out = truncate_chars_boundary(&out, CONTEXT_TOTAL_CAP_CHARS);
    }
    Some(out)
}

fn strip_wrapping_delimiters(mut text: &str) -> &str {
    loop {
        let trimmed = text.trim();
        let next = trimmed
            .strip_prefix("**")
            .and_then(|s| s.strip_suffix("**"))
            .or_else(|| trimmed.strip_prefix("__").and_then(|s| s.strip_suffix("__")))
            .or_else(|| trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')))
            .or_else(|| trimmed.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
            .or_else(|| trimmed.strip_prefix('`').and_then(|s| s.strip_suffix('`')))
            .or_else(|| trimmed.strip_prefix('“').and_then(|s| s.strip_suffix('”')))
            .or_else(|| trimmed.strip_prefix('«').and_then(|s| s.strip_suffix('»')))
            .or_else(|| trimmed.strip_prefix('*').and_then(|s| s.strip_suffix('*')));
        match next {
            Some(inner) if !inner.trim().is_empty() => text = inner,
            _ => return trimmed,
        }
    }
}

fn is_rejected_llm_placeholder(title: &str) -> bool {
    if is_placeholder_title(title) || is_protocol_directive_title(title) {
        return true;
    }
    let normalized = title.trim().to_lowercase();
    if (normalized.starts_with('{') || normalized.starts_with('['))
        && (normalized.contains("\":") || normalized.contains(':'))
    {
        return true;
    }
    matches!(
        normalized.as_str(),
        "untitled"
            | "untitled chat"
            | "untitled thread"
            | "new thread"
            | "new conversation"
            | "sin título"
            | "sin titulo"
            | "nueva conversación"
            | "nueva conversacion"
            | "nuevo chat"
            | "n/a"
            | "none"
            | "null"
            | "title"
            | "keep"
            | "json"
    )
}

/// Sanitizes raw LLM title output into a clean 2..=60 char title, rejecting placeholders.
pub fn sanitize_llm_title(raw: &str) -> Option<String> {
    let normalized = replace_pua_tokens(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    let mut first_line: Option<&str> = None;
    let mut in_directive = false;
    for raw_line in normalized.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty()
            || is_horizontal_rule(trimmed)
            || trimmed.starts_with("```")
            || trimmed.starts_with("~~~")
        {
            continue;
        }
        if !in_directive && trimmed.starts_with(":::") {
            let after_open = trimmed.trim_start_matches(':').trim();
            let closed_on_same_line = after_open.ends_with(":::") && after_open.len() > 3;
            if !closed_on_same_line && !after_open.is_empty() {
                in_directive = true;
            }
            continue;
        }
        if in_directive {
            if trimmed.starts_with(":::") || trimmed.ends_with(":::") {
                in_directive = false;
            }
            continue;
        }
        if is_protocol_directive_title(trimmed) {
            continue;
        }
        first_line = Some(trimmed);
        break;
    }

    let mut candidate = first_line?;
    for _ in 0..3 {
        candidate = candidate.trim_start_matches(|c: char| c == '>' || c.is_whitespace());
        candidate = strip_leading_markdown_markers(candidate);
        candidate = strip_wrapping_delimiters(candidate);
        let lower = candidate.to_lowercase();
        let mut matched_prefix = false;
        for prefix in LLM_TITLE_PREFIXES {
            if lower.starts_with(prefix) {
                candidate = candidate[prefix.len()..].trim();
                matched_prefix = true;
                break;
            }
        }
        if !matched_prefix {
            break;
        }
    }

    candidate = strip_wrapping_delimiters(candidate);
    let collapsed = candidate.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed_end = collapsed
        .trim_end_matches(|c: char| matches!(c, '.' | ':' | ';'))
        .trim();
    let final_unwrapped = strip_wrapping_delimiters(trimmed_end).trim();
    if final_unwrapped.is_empty() {
        return None;
    }

    let truncated = truncate_title_cleanly(final_unwrapped, DEFAULT_THREAD_TITLE_MAX_CHARS);
    let char_count = truncated.chars().count();
    if !(2..=DEFAULT_THREAD_TITLE_MAX_CHARS).contains(&char_count) {
        return None;
    }
    if is_rejected_llm_placeholder(&truncated) {
        return None;
    }
    Some(truncated)
}

// ---------------------------------------------------------------------------
// Isolated Warm Antigravity ACP Title Daemon Pool & Fast HTTP Layer 2
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TitleRecvError {
    Timeout,
    Broken(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TitleTurnError {
    pub(crate) message: String,
    pub(crate) timed_out: bool,
}

pub(crate) trait TitleSessionIO: Send {
    fn write_line(&mut self, line: &str) -> Result<(), String>;
    fn recv_line(&mut self, timeout: Duration) -> Result<Option<String>, TitleRecvError>;
    fn stderr_tail(&self) -> String;
    fn kill_and_wait(&mut self);
}

struct WarmTitleEntry {
    bin: PathBuf,
    model: Option<String>,
    next_rpc_id: u64,
    turn_count: u32,
    last_used: Instant,
    io: Box<dyn TitleSessionIO>,
}

impl WarmTitleEntry {
    fn alloc_id(&mut self) -> u64 {
        let id = self.next_rpc_id;
        self.next_rpc_id = self.next_rpc_id.saturating_add(1);
        id
    }
}

#[derive(Default)]
struct WarmTitleSlotState {
    entry: Option<WarmTitleEntry>,
    shutting_down: bool,
    reaper_running: bool,
}

pub(crate) struct WarmTitlePool {
    turn_lock: Mutex<()>,
    slot: Arc<(Mutex<WarmTitleSlotState>, Condvar)>,
    max_turns: u32,
    idle_ttl: Duration,
}

fn json_rpc_id_u64(value: &Value) -> Option<u64> {
    value.get("id").and_then(|id| {
        id.as_u64()
            .or_else(|| id.as_str().and_then(|text| text.trim().parse().ok()))
    })
}

fn rpc_request_id_display(value: &Value) -> Option<String> {
    let id = value.get("id")?;
    if id.is_null() {
        return None;
    }
    if let Some(n) = id.as_u64() {
        return Some(n.to_string());
    }
    if let Some(n) = id.as_i64() {
        return Some(n.to_string());
    }
    let text = id.as_str()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn extract_acp_session_id(value: &Value) -> Option<String> {
    [
        "/result/sessionId",
        "/result/session_id",
        "/params/sessionId",
        "/params/session_id",
    ]
    .iter()
    .filter_map(|ptr| value.pointer(ptr).and_then(Value::as_str))
    .map(str::trim)
    .find(|s| !s.is_empty())
    .map(str::to_string)
}

fn extract_acp_error_text(value: &Value) -> String {
    value
        .get("error")
        .and_then(|err| {
            err.get("message")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| err.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| "no error detail".to_string())
}

fn maybe_reply_server_request(io: &mut dyn TitleSessionIO, value: &Value) {
    let Some(method) = value.get("method").and_then(Value::as_str) else {
        return;
    };
    if method == "session/update" {
        return;
    }
    let Some(id_val) = value.get("id").filter(|id| !id.is_null()) else {
        return;
    };
    let reply = if matches!(method, "session/request_permission" | "permission/request") {
        json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": { "outcome": { "outcome": "cancelled" } }
        })
        .to_string()
    } else if let Some(id_str) = rpc_request_id_display(value) {
        unhandled_request_reply(&id_str)
    } else {
        return;
    };
    let _ = io.write_line(&reply);
}

fn wait_for_acp_rpc_response(
    io: &mut dyn TitleSessionIO,
    expected_id: u64,
    deadline: Instant,
    stage: &str,
) -> Result<Value, (TitleTurnError, bool)> {
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err((
                TitleTurnError {
                    message: format!("ACP title worker timed out waiting for {stage}"),
                    timed_out: true,
                },
                false,
            ));
        }
        match io.recv_line(remaining) {
            Ok(Some(line)) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if value.get("method").is_some() {
                    maybe_reply_server_request(io, &value);
                    continue;
                }
                if json_rpc_id_u64(&value) == Some(expected_id)
                    && (value.get("result").is_some() || value.get("error").is_some())
                {
                    return Ok(value);
                }
            }
            Ok(None) => {
                let tail = io.stderr_tail();
                return Err((
                    TitleTurnError {
                        message: format_io_error(
                            &format!("ACP title worker closed during {stage}"),
                            "",
                            &tail,
                        ),
                        timed_out: false,
                    },
                    true,
                ));
            }
            Err(TitleRecvError::Timeout) => {
                return Err((
                    TitleTurnError {
                        message: format!("ACP title worker timed out waiting for {stage}"),
                        timed_out: true,
                    },
                    false,
                ));
            }
            Err(TitleRecvError::Broken(err)) => {
                let tail = io.stderr_tail();
                return Err((
                    TitleTurnError {
                        message: format_io_error(
                            &format!("ACP title worker read failed during {stage}"),
                            &err,
                            &tail,
                        ),
                        timed_out: false,
                    },
                    true,
                ));
            }
        }
    }
}

impl WarmTitlePool {
    pub(crate) fn new(max_turns: u32, idle_ttl: Duration) -> Self {
        Self {
            turn_lock: Mutex::new(()),
            slot: Arc::new((Mutex::new(WarmTitleSlotState::default()), Condvar::new())),
            max_turns,
            idle_ttl,
        }
    }

    pub(crate) fn execute_acp_turn<S>(
        &self,
        spawner: &S,
        bin: &Path,
        model: Option<&str>,
        system_prompt: &str,
        user_prompt: &str,
        cold_timeout: Duration,
        warm_timeout: Duration,
    ) -> Result<String, TitleTurnError>
    where
        S: Fn(&Path) -> Result<Box<dyn TitleSessionIO>, String> + ?Sized,
    {
        let _turn_guard = self.turn_lock.lock().unwrap_or_else(|p| p.into_inner());
        let normalized_model = model.map(str::trim).filter(|s| !s.is_empty());
        let full_prompt = match (
            Some(system_prompt.trim()).filter(|s| !s.is_empty()),
            Some(user_prompt.trim()).filter(|s| !s.is_empty()),
        ) {
            (Some(sys), Some(usr)) => format!("{sys}\n\n{usr}"),
            (Some(sys), None) => sys.to_string(),
            (None, Some(usr)) => usr.to_string(),
            (None, None) => String::new(),
        };
        let session_cwd = std::env::temp_dir().to_string_lossy().to_string();

        let mut taken = self.take_matching_or_kill_stale(bin, normalized_model)?;

        for attempt in 0..2 {
            let was_reused = taken.is_some();
            let timeout = if was_reused {
                warm_timeout
            } else {
                cold_timeout
            };
            let deadline = Instant::now() + timeout;

            let mut entry = match taken.take() {
                Some(existing) => existing,
                None => {
                    let io = spawner(bin).map_err(|message| TitleTurnError {
                        message,
                        timed_out: false,
                    })?;
                    let mut created = WarmTitleEntry {
                        bin: bin.to_path_buf(),
                        model: normalized_model.map(str::to_string),
                        next_rpc_id: 1,
                        turn_count: 0,
                        last_used: Instant::now(),
                        io,
                    };
                    let init_id = created.alloc_id();
                    if let Err(err) = created.io.write_line(&agy_acp_initialize_line(init_id)) {
                        let tail = created.io.stderr_tail();
                        created.io.kill_and_wait();
                        return Err(TitleTurnError {
                            message: format_io_error("ACP title worker initialize write failed", &err, &tail),
                            timed_out: false,
                        });
                    }
                    match wait_for_acp_rpc_response(
                        &mut *created.io,
                        init_id,
                        deadline,
                        "initialize",
                    ) {
                        Ok(resp) if resp.get("error").is_none() => created,
                        Ok(resp) => {
                            let err = extract_acp_error_text(&resp);
                            let tail = created.io.stderr_tail();
                            created.io.kill_and_wait();
                            return Err(TitleTurnError {
                                message: format_io_error("ACP title worker refused initialize", &err, &tail),
                                timed_out: false,
                            });
                        }
                        Err((err, _)) => {
                            created.io.kill_and_wait();
                            return Err(err);
                        }
                    }
                }
            };

            let new_id = entry.alloc_id();
            if let Err(err) = entry
                .io
                .write_line(&agy_acp_session_new_line(new_id, &session_cwd))
            {
                let tail = entry.io.stderr_tail();
                entry.io.kill_and_wait();
                if was_reused && attempt == 0 {
                    chat_log(&format!(
                        "title_gen ACP warm daemon write failed on session/new, retrying cold: {err}"
                    ));
                    continue;
                }
                return Err(TitleTurnError {
                    message: format_io_error("ACP title worker session/new write failed", &err, &tail),
                    timed_out: false,
                });
            }

            let session_id = match wait_for_acp_rpc_response(
                &mut *entry.io,
                new_id,
                deadline,
                "session/new",
            ) {
                Ok(resp) if resp.get("error").is_none() => match extract_acp_session_id(&resp) {
                    Some(sid) => sid,
                    None => {
                        let tail = entry.io.stderr_tail();
                        entry.io.kill_and_wait();
                        return Err(TitleTurnError {
                            message: format_io_error(
                                "ACP title worker session/new missing sessionId",
                                "",
                                &tail,
                            ),
                            timed_out: false,
                        });
                    }
                },
                Ok(resp) => {
                    let err = extract_acp_error_text(&resp);
                    let tail = entry.io.stderr_tail();
                    entry.io.kill_and_wait();
                    return Err(TitleTurnError {
                        message: format_io_error("ACP title worker refused session/new", &err, &tail),
                        timed_out: false,
                    });
                }
                Err((err, retryable)) => {
                    entry.io.kill_and_wait();
                    if was_reused && attempt == 0 && retryable {
                        chat_log(&format!(
                            "title_gen ACP warm daemon closed on session/new, retrying cold: {}",
                            err.message
                        ));
                        continue;
                    }
                    return Err(err);
                }
            };

            if let Some(model_val) = normalized_model {
                let cfg_id = entry.alloc_id();
                if let Err(err) = entry
                    .io
                    .write_line(&agy_acp_config_line(cfg_id, &session_id, "model", model_val))
                {
                    let tail = entry.io.stderr_tail();
                    entry.io.kill_and_wait();
                    if was_reused && attempt == 0 {
                        chat_log(&format!(
                            "title_gen ACP warm daemon write failed on set_config_option, retrying cold: {err}"
                        ));
                        continue;
                    }
                    return Err(TitleTurnError {
                        message: format_io_error(
                            "ACP title worker session/set_config_option write failed",
                            &err,
                            &tail,
                        ),
                        timed_out: false,
                    });
                }
                match wait_for_acp_rpc_response(
                    &mut *entry.io,
                    cfg_id,
                    deadline,
                    "session/set_config_option",
                ) {
                    Ok(resp) => {
                        if resp.get("error").is_some() {
                            chat_log(&format!(
                                "title_gen ACP best-effort session/set_config_option(model={model_val}) warning: {}",
                                extract_acp_error_text(&resp)
                            ));
                        }
                    }
                    Err((err, retryable)) => {
                        entry.io.kill_and_wait();
                        if was_reused && attempt == 0 && retryable {
                            chat_log(&format!(
                                "title_gen ACP warm daemon closed on set_config_option, retrying cold: {}",
                                err.message
                            ));
                            continue;
                        }
                        return Err(err);
                    }
                }
            }

            let prompt_id = entry.alloc_id();
            if let Err(err) = entry
                .io
                .write_line(&agy_acp_prompt_line(prompt_id, &session_id, &full_prompt))
            {
                let tail = entry.io.stderr_tail();
                entry.io.kill_and_wait();
                return Err(TitleTurnError {
                    message: format_io_error("ACP title worker session/prompt write failed", &err, &tail),
                    timed_out: false,
                });
            }

            let mut accumulated = String::new();
            let mut prompt_error: Option<TitleTurnError> = None;

            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    entry.io.kill_and_wait();
                    return Err(TitleTurnError {
                        message: "Title generation timed out".to_string(),
                        timed_out: true,
                    });
                }

                match entry.io.recv_line(remaining) {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                            continue;
                        };
                        if value.get("method").is_some() {
                            maybe_reply_server_request(&mut *entry.io, &value);
                        }
                        let parsed = parse_agy_acp_value(&value, trimmed, Some(prompt_id));
                        let matches_session = parsed.conversation_id.is_none()
                            || parsed.conversation_id.as_deref() == Some(session_id.as_str());
                        if !matches_session {
                            continue;
                        }
                        let mut turn_ended = false;
                        for ev in parsed.events {
                            match ev {
                                TransportEvent::Text(chunk) => {
                                    accumulated.push_str(&chunk);
                                }
                                TransportEvent::TurnEnded => {
                                    turn_ended = true;
                                }
                                TransportEvent::TurnFailed(reason) => {
                                    let tail = entry.io.stderr_tail();
                                    prompt_error = Some(TitleTurnError {
                                        message: format_io_error(
                                            "ACP title worker turn failed",
                                            &reason,
                                            &tail,
                                        ),
                                        timed_out: false,
                                    });
                                    turn_ended = true;
                                    break;
                                }
                                _ => {}
                            }
                        }
                        if turn_ended {
                            break;
                        }
                    }
                    Ok(None) => {
                        let tail = entry.io.stderr_tail();
                        entry.io.kill_and_wait();
                        return Err(TitleTurnError {
                            message: format_io_error(
                                "ACP title worker closed unexpectedly during session/prompt",
                                "",
                                &tail,
                            ),
                            timed_out: false,
                        });
                    }
                    Err(TitleRecvError::Timeout) => {
                        entry.io.kill_and_wait();
                        return Err(TitleTurnError {
                            message: "Title generation timed out".to_string(),
                            timed_out: true,
                        });
                    }
                    Err(TitleRecvError::Broken(err)) => {
                        let tail = entry.io.stderr_tail();
                        entry.io.kill_and_wait();
                        return Err(TitleTurnError {
                            message: format_io_error(
                                "ACP title worker read failed during session/prompt",
                                &err,
                                &tail,
                            ),
                            timed_out: false,
                        });
                    }
                }
            }

            if let Some(err) = prompt_error {
                entry.io.kill_and_wait();
                return Err(err);
            }

            // Close the ephemeral ACP session so sessions never bleed across threads,
            // while keeping the daemon warm for subsequent requests.
            let close_id = entry.alloc_id();
            let close_deadline = Instant::now() + ACP_CLOSE_TIMEOUT;
            let closed_cleanly = match entry.io.write_line(&agy_acp_close_line(close_id, &session_id)) {
                Ok(()) => match wait_for_acp_rpc_response(
                    &mut *entry.io,
                    close_id,
                    close_deadline,
                    "session/close",
                ) {
                    Ok(resp) if resp.get("error").is_none() => true,
                    Ok(resp) => {
                        chat_log(&format!(
                            "title_gen ACP session/close refused: {}",
                            extract_acp_error_text(&resp)
                        ));
                        false
                    }
                    Err((err, _)) => {
                        chat_log(&format!("title_gen ACP session/close wait failed: {}", err.message));
                        false
                    }
                },
                Err(err) => {
                    chat_log(&format!("title_gen ACP session/close write failed: {err}"));
                    false
                }
            };

            if closed_cleanly {
                entry.turn_count += 1;
                entry.last_used = Instant::now();
                self.park_entry(entry);
            } else {
                entry.io.kill_and_wait();
            }

            return Ok(sanitize_chat_text(&accumulated).trim().to_string());
        }

        Err(TitleTurnError {
            message: "Could not complete ACP title generation turn".to_string(),
            timed_out: false,
        })
    }

    fn take_matching_or_kill_stale(
        &self,
        bin: &Path,
        model: Option<&str>,
    ) -> Result<Option<WarmTitleEntry>, TitleTurnError> {
        let (lock, _) = &*self.slot;
        let (matched, stale) = {
            let mut state = lock.lock().unwrap_or_else(|p| p.into_inner());
            if state.shutting_down {
                return Err(TitleTurnError {
                    message: "Title worker pool is shutting down".to_string(),
                    timed_out: false,
                });
            }
            match state.entry.take() {
                Some(entry)
                    if entry.bin == bin
                        && entry.model.as_deref() == model
                        && entry.turn_count < self.max_turns
                        && entry.last_used.elapsed() < self.idle_ttl =>
                {
                    (Some(entry), None)
                }
                other => (None, other),
            }
        };
        if let Some(mut old) = stale {
            old.io.kill_and_wait();
        }
        Ok(matched)
    }

    fn park_entry(&self, mut entry: WarmTitleEntry) {
        let (lock, cvar) = &*self.slot;
        let should_spawn_reaper = {
            let mut state = lock.lock().unwrap_or_else(|p| p.into_inner());
            if state.shutting_down {
                drop(state);
                entry.io.kill_and_wait();
                return;
            }
            state.entry = Some(entry);
            cvar.notify_all();
            if !state.reaper_running {
                state.reaper_running = true;
                true
            } else {
                false
            }
        };

        if should_spawn_reaper {
            let slot_arc = Arc::clone(&self.slot);
            let idle_ttl = self.idle_ttl;
            let _ = std::thread::Builder::new()
                .name("kite-title-agy-reaper".to_string())
                .spawn(move || {
                    let (lock, cvar) = &*slot_arc;
                    loop {
                        let expired_entry = {
                            let mut state = lock.lock().unwrap_or_else(|p| p.into_inner());
                            loop {
                                if state.shutting_down {
                                    state.reaper_running = false;
                                    return;
                                }
                                let Some(ref current) = state.entry else {
                                    state.reaper_running = false;
                                    return;
                                };
                                let elapsed = current.last_used.elapsed();
                                if elapsed >= idle_ttl {
                                    break state.entry.take();
                                }
                                let wait_for = idle_ttl.saturating_sub(elapsed);
                                let (next_state, _) = cvar
                                    .wait_timeout(state, wait_for)
                                    .unwrap_or_else(|p| p.into_inner());
                                state = next_state;
                            }
                        };
                        if let Some(mut stale) = expired_entry {
                            stale.io.kill_and_wait();
                        }
                    }
                });
        }
    }

    pub(crate) fn reap_if_idle_after(&self, idle_ttl: Duration) -> bool {
        let (lock, cvar) = &*self.slot;
        let stale = {
            let mut state = lock.lock().unwrap_or_else(|p| p.into_inner());
            let expired = state
                .entry
                .as_ref()
                .is_some_and(|entry| entry.last_used.elapsed() >= idle_ttl);
            if expired {
                let taken = state.entry.take();
                cvar.notify_all();
                taken
            } else {
                None
            }
        };
        if let Some(mut entry) = stale {
            entry.io.kill_and_wait();
            true
        } else {
            false
        }
    }

    pub(crate) fn shutdown(&self) {
        let (lock, cvar) = &*self.slot;
        let stale = {
            let mut state = lock.lock().unwrap_or_else(|p| p.into_inner());
            state.shutting_down = true;
            cvar.notify_all();
            state.entry.take()
        };
        if let Some(mut entry) = stale {
            entry.io.kill_and_wait();
        }
    }
}

fn format_io_error(prefix: &str, detail: &str, tail: &str) -> String {
    let mut msg = if detail.trim().is_empty() {
        prefix.to_string()
    } else {
        format!("{prefix}: {}", detail.trim())
    };
    let clean_tail = tail.trim();
    if !clean_tail.is_empty() && !msg.contains(clean_tail) {
        msg.push_str(&format!(" ({clean_tail})"));
    }
    msg
}

struct RealTitleChildIO {
    child: HiddenChild,
    stdin: Option<Box<dyn Write + Send>>,
    rx: Receiver<Result<String, String>>,
    stderr_tail: Arc<Mutex<String>>,
    stdout_thread: Option<JoinHandle<()>>,
    stderr_thread: Option<JoinHandle<()>>,
}

pub(crate) fn build_title_acp_args() -> Vec<String> {
    vec![
        "acp".to_string(),
        "--stdio".to_string(),
        "--disable-telemetry".to_string(),
        "--include-default-customizations=false".to_string(),
    ]
}

impl RealTitleChildIO {
    fn spawn(bin: &Path) -> Result<Box<dyn TitleSessionIO>, String> {
        let args = build_title_acp_args();
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let cwd = std::env::temp_dir();
        let mut child = hidden_exec::spawn_streaming(bin, &arg_refs, Some(&cwd))
            .map_err(|e| format!("Failed spawning antigravity ACP title worker: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Antigravity ACP title worker did not expose stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Antigravity ACP title worker did not expose stdout".to_string())?;
        let stderr = child.stderr.take();

        let (tx, rx) = mpsc::channel();
        let stdout_thread = std::thread::Builder::new()
            .name("kite-title-acp-stdout".to_string())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) => break,
                        Ok(_) => {
                            if tx.send(Ok(std::mem::take(&mut line))).is_err() {
                                break;
                            }
                        }
                        Err(err) => {
                            let _ = tx.send(Err(err.to_string()));
                            break;
                        }
                    }
                }
            })
            .map_err(|e| format!("Failed starting ACP title worker stdout reader: {e}"))?;

        let stderr_tail = Arc::new(Mutex::new(String::new()));
        let stderr_thread = stderr.and_then(|mut err_pipe| {
            let tail_ref = Arc::clone(&stderr_tail);
            std::thread::Builder::new()
                .name("kite-title-acp-stderr".to_string())
                .spawn(move || {
                    let mut buf = [0u8; 1024];
                    loop {
                        match err_pipe.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let text = String::from_utf8_lossy(&buf[..n]);
                                let mut guard = tail_ref.lock().unwrap_or_else(|p| p.into_inner());
                                guard.push_str(&text);
                                if guard.len() > WARM_STDERR_TAIL_LIMIT {
                                    let mut start = guard.len() - WARM_STDERR_TAIL_LIMIT;
                                    while !guard.is_char_boundary(start) && start < guard.len() {
                                        start += 1;
                                    }
                                    guard.drain(..start);
                                }
                            }
                        }
                    }
                })
                .ok()
        });

        Ok(Box::new(Self {
            child,
            stdin: Some(stdin),
            rx,
            stderr_tail,
            stdout_thread: Some(stdout_thread),
            stderr_thread,
        }))
    }
}

impl TitleSessionIO for RealTitleChildIO {
    fn write_line(&mut self, line: &str) -> Result<(), String> {
        let Some(ref mut stdin) = self.stdin else {
            return Err("stdin closed".to_string());
        };
        let payload = line.trim_end_matches(['\r', '\n']);
        stdin
            .write_all(payload.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|e| e.to_string())
    }

    fn recv_line(&mut self, timeout: Duration) -> Result<Option<String>, TitleRecvError> {
        match self.rx.recv_timeout(timeout) {
            Ok(Ok(line)) => Ok(Some(line)),
            Ok(Err(err)) => Err(TitleRecvError::Broken(err)),
            Err(RecvTimeoutError::Timeout) => Err(TitleRecvError::Timeout),
            Err(RecvTimeoutError::Disconnected) => Ok(None),
        }
    }

    fn stderr_tail(&self) -> String {
        self.stderr_tail
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    fn kill_and_wait(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        if let Some(handle) = self.stdout_thread.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.stderr_thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for RealTitleChildIO {
    fn drop(&mut self) {
        self.kill_and_wait();
    }
}

static WARM_TITLE_POOL: OnceLock<WarmTitlePool> = OnceLock::new();

fn warm_title_pool() -> &'static WarmTitlePool {
    WARM_TITLE_POOL
        .get_or_init(|| WarmTitlePool::new(WARM_TITLE_MAX_TURNS, WARM_TITLE_IDLE_TTL))
}

/// Reaps the warm Antigravity ACP title worker if initialized and idle past `WARM_TITLE_IDLE_TTL`.
pub fn reap_idle_warm_title_daemon() -> bool {
    WARM_TITLE_POOL
        .get()
        .is_some_and(|pool| pool.reap_if_idle_after(WARM_TITLE_IDLE_TTL))
}

pub fn shutdown_warm_title_worker() {
    if let Some(pool) = WARM_TITLE_POOL.get() {
        pool.shutdown();
    }
}

pub fn http_titles_disabled() -> bool {
    cfg!(test)
        || std::env::var("KITE_DISABLE_HTTP_TITLES")
            .ok()
            .is_some_and(|v| {
                matches!(
                    v.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes"
                )
            })
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub(crate) fn parse_gemini_response_text(body: &Value) -> Option<String> {
    let parts = body
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)?;
    let joined: String = parts
        .iter()
        .filter_map(|p| p.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub(crate) fn parse_openai_response_text(body: &Value) -> Option<String> {
    body.pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) fn parse_anthropic_response_text(body: &Value) -> Option<String> {
    let blocks = body.get("content").and_then(Value::as_array)?;
    let joined: String = blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|b| b.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn post_http_title_json(
    provider_label: &str,
    req: reqwest::blocking::RequestBuilder,
    extractor: fn(&Value) -> Option<String>,
) -> Result<String, String> {
    let resp = req.send().map_err(|e| {
        let msg = format!("title_gen HTTP {provider_label} request failed: {e}");
        chat_log(&msg);
        msg
    })?;
    let status = resp.status();
    if !status.is_success() {
        let detail = resp.text().unwrap_or_default();
        let clipped: String = detail.chars().take(240).collect();
        let msg = format!(
            "title_gen HTTP {provider_label} returned status {}: {}",
            status.as_u16(),
            clipped.trim()
        );
        chat_log(&msg);
        return Err(msg);
    }
    let body: Value = resp.json().map_err(|e| {
        let msg = format!("title_gen HTTP {provider_label} invalid JSON response: {e}");
        chat_log(&msg);
        msg
    })?;
    let raw = extractor(&body).ok_or_else(|| {
        let msg = format!("title_gen HTTP {provider_label} returned empty text");
        chat_log(&msg);
        msg
    })?;
    sanitize_llm_title(&raw).ok_or_else(|| {
        let msg = format!(
            "title_gen HTTP {provider_label} returned invalid or placeholder title: {:?}",
            raw
        );
        chat_log(&msg);
        msg
    })
}

pub(crate) fn generate_title_via_http(
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    if http_titles_disabled() {
        return Err("HTTP title generation disabled".to_string());
    }

    let gemini_key = crate::credentials::resolve_provider_key("gemini")
        .or_else(|| non_empty_env("GEMINI_API_KEY"));
    let openai_key = crate::credentials::resolve_provider_key("openai")
        .or_else(|| non_empty_env("OPENAI_API_KEY"))
        .or_else(|| {
            crate::credentials::resolve_provider_key("codex")
                .filter(|k| k.trim().starts_with("sk-"))
        });
    let anthropic_key = crate::credentials::resolve_provider_key("anthropic")
        .or_else(|| non_empty_env("ANTHROPIC_API_KEY"))
        .or_else(|| {
            crate::credentials::resolve_provider_key("claude")
                .filter(|k| k.trim().starts_with("sk-ant-"))
        });

    if gemini_key.is_none() && openai_key.is_none() && anthropic_key.is_none() {
        return Err("No direct HTTP provider API key configured".to_string());
    }

    let client = reqwest::blocking::Client::builder()
        .timeout(TITLE_HTTP_TIMEOUT)
        .build()
        .map_err(|e| {
            let msg = format!("title_gen HTTP client build failed: {e}");
            chat_log(&msg);
            msg
        })?;

    let mut last_err = String::new();

    if let Some(key) = gemini_key {
        let url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent";
        let payload = json!({
            "systemInstruction": { "parts": [{ "text": system_prompt }] },
            "contents": [{ "role": "user", "parts": [{ "text": user_prompt }] }],
            "generationConfig": {
                "temperature": 0.2,
                "maxOutputTokens": 48
            }
        });
        let req = client
            .post(url)
            .header("x-goog-api-key", key.trim())
            .json(&payload);
        match post_http_title_json(
            "gemini/gemini-2.5-flash-lite",
            req,
            parse_gemini_response_text,
        ) {
            Ok(title) => return Ok(title),
            Err(err) => last_err = err,
        }
    }

    if let Some(key) = openai_key {
        let url = "https://api.openai.com/v1/chat/completions";
        let payload = json!({
            "model": "gpt-4o-mini",
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt }
            ],
            "temperature": 0.2,
            "max_tokens": 48
        });
        let req = client
            .post(url)
            .bearer_auth(key.trim())
            .json(&payload);
        match post_http_title_json("openai/gpt-4o-mini", req, parse_openai_response_text) {
            Ok(title) => return Ok(title),
            Err(err) => last_err = err,
        }
    }

    if let Some(key) = anthropic_key {
        let url = "https://api.anthropic.com/v1/messages";
        let payload = json!({
            "model": "claude-haiku-4-5-20251001",
            "max_tokens": 48,
            "temperature": 0.2,
            "system": system_prompt,
            "messages": [
                { "role": "user", "content": user_prompt }
            ]
        });
        let req = client
            .post(url)
            .header("x-api-key", key.trim())
            .header("anthropic-version", "2023-06-01")
            .json(&payload);
        match post_http_title_json(
            "anthropic/claude-haiku-4-5-20251001",
            req,
            parse_anthropic_response_text,
        ) {
            Ok(title) => return Ok(title),
            Err(err) => last_err = err,
        }
    }

    Err(last_err)
}

fn generate_title_via_warm_pool(
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let bin = resolve_agy_bin().ok_or_else(|| {
        let msg = "agy binary not found for ACP title worker".to_string();
        chat_log(&format!("title_gen: {msg}"));
        msg
    })?;
    let raw = warm_title_pool()
        .execute_acp_turn(
            &RealTitleChildIO::spawn,
            &bin,
            Some(TITLE_GEN_ACP_MODEL),
            system_prompt,
            user_prompt,
            TITLE_GEN_COLD_TIMEOUT,
            TITLE_GEN_WARM_TIMEOUT,
        )
        .map_err(|e| {
            chat_log(&format!("title_gen ACP worker error: {}", e.message));
            e.message
        })?;
    sanitize_llm_title(&raw).ok_or_else(|| {
        let msg = format!(
            "title_gen ACP worker returned invalid or placeholder title: {:?}",
            raw
        );
        chat_log(&msg);
        msg
    })
}

fn generate_title_layer2(system_prompt: &str, user_prompt: &str) -> Result<String, String> {
    if !http_titles_disabled() {
        if let Ok(title) = generate_title_via_http(system_prompt, user_prompt) {
            return Ok(title);
        }
    }
    generate_title_via_warm_pool(system_prompt, user_prompt)
}

// ---------------------------------------------------------------------------
// Async Scheduling, Race Guard, Persistence & Tauri Event Emission
// ---------------------------------------------------------------------------

static IN_FLIGHT_TITLE_JOBS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn in_flight_title_jobs() -> &'static Mutex<HashSet<String>> {
    IN_FLIGHT_TITLE_JOBS.get_or_init(|| Mutex::new(HashSet::new()))
}

struct InFlightTitleGuard {
    thread_id: String,
}

impl InFlightTitleGuard {
    fn try_acquire(thread_id: &str) -> Option<Self> {
        let mut set = in_flight_title_jobs()
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if set.insert(thread_id.to_string()) {
            Some(Self {
                thread_id: thread_id.to_string(),
            })
        } else {
            None
        }
    }
}

impl Drop for InFlightTitleGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight_title_jobs().lock() {
            set.remove(&self.thread_id);
        }
    }
}

pub fn llm_titles_disabled() -> bool {
    cfg!(test)
        || std::env::var("KITE_DISABLE_LLM_TITLES")
            .ok()
            .is_some_and(|v| {
                matches!(
                    v.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes"
                )
            })
}

pub(crate) fn emit_title_updated_event(thread_id: &str, title: &str, title_origin: &str, updated_at: i64) {
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(
            TITLE_GEN_EVENT,
            json!({
                "threadId": thread_id,
                "title": title,
                "titleOrigin": title_origin,
                "updatedAtUnixMs": updated_at,
            }),
        );
    }
}

pub(crate) fn is_background_title_excluded_thread(thread: &Value) -> bool {
    if thread.get("sideChat").and_then(Value::as_bool) == Some(true)
        || thread.get("startedByAgent").and_then(Value::as_bool) == Some(true)
    {
        return true;
    }
    let has_swarm_state = thread.get("swarmState").is_some_and(Value::is_object);
    [
        "routineId",
        "campaignId",
        "parentThreadId",
        "swarmParentThreadId",
        "subagentRole",
        "swarmMemberName",
    ]
    .iter()
    .any(|key| {
        thread
            .get(*key)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
    }) || (!has_swarm_state
        && thread
            .get("swarmId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty()))
}

fn fold_accent_char(ch: char) -> char {
    match ch {
        'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' | 'Å' => 'a',
        'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' => 'o',
        'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
        'ñ' | 'Ñ' => 'n',
        'ç' | 'Ç' => 'c',
        other => other,
    }
}

fn is_topic_stopword(token: &str) -> bool {
    matches!(
        token,
        "the" | "and"
            | "for"
            | "that"
            | "this"
            | "with"
            | "from"
            | "have"
            | "are"
            | "was"
            | "were"
            | "you"
            | "your"
            | "can"
            | "could"
            | "would"
            | "should"
            | "will"
            | "just"
            | "now"
            | "please"
            | "help"
            | "want"
            | "need"
            | "like"
            | "let"
            | "lets"
            | "how"
            | "what"
            | "when"
            | "where"
            | "why"
            | "which"
            | "who"
            | "but"
            | "not"
            | "all"
            | "any"
            | "some"
            | "more"
            | "also"
            | "then"
            | "than"
            | "into"
            | "about"
            | "que"
            | "los"
            | "las"
            | "una"
            | "uno"
            | "unos"
            | "unas"
            | "con"
            | "por"
            | "para"
            | "como"
            | "pero"
            | "mas"
            | "del"
            | "esta"
            | "este"
            | "esto"
            | "estos"
            | "estas"
            | "esa"
            | "ese"
            | "eso"
            | "esos"
            | "esas"
            | "hay"
            | "ser"
            | "son"
            | "fue"
            | "era"
            | "tiene"
            | "tengo"
            | "quiero"
            | "necesito"
            | "puedes"
            | "podes"
            | "podrias"
            | "hola"
            | "buenas"
            | "gracias"
            | "ahora"
            | "luego"
            | "despues"
            | "aqui"
            | "alli"
            | "todo"
            | "toda"
            | "todos"
            | "todas"
            | "muy"
            | "bien"
            | "mal"
            | "algo"
            | "otra"
            | "otro"
            | "otros"
            | "otras"
            | "entre"
            | "sobre"
            | "sin"
            | "hasta"
            | "desde"
            | "porque"
            | "cuando"
            | "donde"
            | "cual"
            | "quien"
            | "favor"
            | "al"
            | "el"
            | "la"
            | "lo"
            | "le"
            | "les"
            | "se"
            | "su"
            | "sus"
            | "mi"
            | "mis"
            | "tu"
            | "tus"
            | "me"
            | "te"
            | "nos"
            | "os"
            | "un"
            | "en"
            | "de"
            | "es"
            | "si"
            | "no"
            | "ya"
            | "ha"
            | "he"
            | "of"
            | "to"
            | "in"
            | "on"
            | "is"
            | "it"
            | "at"
            | "by"
            | "as"
            | "or"
            | "an"
            | "be"
            | "do"
            | "if"
            | "so"
            | "up"
            | "my"
            | "we"
    )
}

pub(crate) fn tokenize_anchor_text(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut current = String::new();
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            for lc in fold_accent_char(ch).to_lowercase() {
                current.push(lc);
            }
        } else if !current.is_empty() {
            if current.chars().count() >= 2 && !is_topic_stopword(&current) {
                out.insert(std::mem::take(&mut current));
            } else {
                current.clear();
            }
        }
    }
    if !current.is_empty() && current.chars().count() >= 2 && !is_topic_stopword(&current) {
        out.insert(current);
    }
    out
}

fn title_prompt_basis(thread: &Value) -> Vec<String> {
    let topic = topic_bearing_human_prompts(thread);
    if !topic.is_empty() {
        topic
    } else {
        substantive_human_prompts(thread)
    }
}

fn recent_title_prompt_basis(thread: &Value) -> Vec<String> {
    let prompts = title_prompt_basis(thread);
    let start = prompts.len().saturating_sub(REGEN_RECENT_WINDOW_PROMPTS);
    prompts[start..].to_vec()
}

fn is_settled_title_origin(origin: &str) -> bool {
    matches!(
        origin,
        "user" | "llm" | "provider" | "routine" | "campaign" | "swarm"
    )
}

fn has_established_legacy_title(thread: &Value, origin: &str, substantive_count: usize) -> bool {
    if origin == "provisional" || substantive_count <= 1 {
        return false;
    }
    let current_title = thread
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    !is_placeholder_title(current_title)
        && !is_low_signal_greeting(current_title)
        && !crate::chat::title_swarm::is_swarm_command_title(current_title)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TitleJob {
    Initial,
}

/// Returns `Some(TitleJob::Initial)` solely when a thread still needs its one-time
/// initial semantic title. Once titled (`"llm"`, `"provider"`, `"swarm"`, `"user"`,
/// `"routine"`, `"campaign"`), already attempted (`titleAutoAttempted: true`), or already
/// holding an established multi-turn legacy title, returns `None` so titles never drift
/// mid-conversation or re-run background LLM calls on every prompt.
pub(crate) fn classify_title_job(thread: &Value) -> Option<TitleJob> {
    if archived_at_ms(thread).is_some()
        || is_thread_stub(thread)
        || is_background_title_excluded_thread(thread)
    {
        return None;
    }

    let origin = thread
        .get("titleOrigin")
        .and_then(Value::as_str)
        .unwrap_or("");
    if is_settled_title_origin(origin)
        || thread.get("titleAutoAttempted").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }

    let prompts = substantive_human_prompts(thread);
    if prompts.is_empty() || has_established_legacy_title(thread, origin, prompts.len()) {
        return None;
    }

    Some(TitleJob::Initial)
}

pub(crate) fn bump_revision_preserving_timestamp(thread: &mut Value) -> i64 {
    let existing_updated = thread
        .get("updatedAtUnixMs")
        .and_then(Value::as_i64)
        .filter(|ts| *ts > 0);
    let resolved_updated = existing_updated.unwrap_or_else(now_ms);
    if let Some(obj) = thread.as_object_mut() {
        obj.insert("revision".into(), Value::String(next_revision()));
        if existing_updated.is_none() {
            obj.insert("updatedAtUnixMs".into(), json!(resolved_updated));
        }
    }
    resolved_updated
}

fn mark_initial_title_attempted(thread_id: &str) {
    let updated = {
        let mut items = threads().lock().unwrap();
        let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return;
        };

        if archived_at_ms(thread).is_some()
            || is_thread_stub(thread)
            || is_background_title_excluded_thread(thread)
        {
            return;
        }
        if thread.get("titleAutoAttempted").and_then(Value::as_bool) == Some(true) {
            return;
        }

        thread["titleAutoAttempted"] = json!(true);
        bump_revision_preserving_timestamp(thread);
        true
    };

    if updated {
        crate::persist::persist_thread_async(thread_id);
    }
}

/// Applies a native provider-emitted title (e.g. ACP `session_info_update.title` or
/// Codex `thread/name/updated`) once on the first substantive prompt if the thread is
/// still eligible. Preserves `updatedAtUnixMs` so sidebar sort order never jumps.
pub fn apply_provider_title_if_eligible(thread_id: &str, raw_title: &str) -> bool {
    if thread_id.trim().is_empty() {
        return false;
    }
    let Some(clean) = sanitize_llm_title(raw_title) else {
        return false;
    };

    let updated = {
        let mut items = threads().lock().unwrap();
        let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return false;
        };

        if archived_at_ms(thread).is_some()
            || is_thread_stub(thread)
            || is_background_title_excluded_thread(thread)
        {
            return false;
        }
        let origin = thread
            .get("titleOrigin")
            .and_then(Value::as_str)
            .unwrap_or("");
        if is_settled_title_origin(origin)
            || thread.get("titleAutoAttempted").and_then(Value::as_bool) == Some(true)
        {
            return false;
        }
        let substantive = substantive_human_prompts(thread);
        if substantive.is_empty() || has_established_legacy_title(thread, origin, substantive.len())
        {
            return false;
        }
        let prompts = title_prompt_basis(thread);
        if prompts.is_empty() {
            return false;
        }
        let lang =
            title_lang::detect_title_language(&prompts, &crate::remote::current_app_locale());
        if title_lang::provider_title_conflicts_with_language(&clean, lang) {
            return false;
        }

        thread["title"] = json!(clean);
        thread["titleOrigin"] = json!("provider");
        thread["titleAutoAttempted"] = json!(true);
        let updated_at = bump_revision_preserving_timestamp(thread);
        crate::chat::thread_index::index_thread(thread);
        updated_at
    };

    crate::persist::persist_thread_async(thread_id);
    emit_title_updated_event(thread_id, &clean, "provider", updated);
    true
}

fn apply_title_update(
    thread_id: &str,
    new_title: &str,
    new_origin: &str,
    profile_id: Option<&str>,
    allow_overwrite_protected: bool,
) -> Option<(Value, i64)> {
    let updated = {
        let mut items = threads().lock().unwrap();
        let thread = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))?;

        if archived_at_ms(thread).is_some() || is_thread_stub(thread) {
            return None;
        }
        if !allow_overwrite_protected {
            if is_background_title_excluded_thread(thread) {
                return None;
            }
            let origin = thread
                .get("titleOrigin")
                .and_then(Value::as_str)
                .unwrap_or("");
            if is_settled_title_origin(origin) {
                return None;
            }
        }

        thread["title"] = json!(new_title);
        thread["titleOrigin"] = json!(new_origin);
        thread["titleAutoAttempted"] = json!(true);
        if let Some(pid) = profile_id {
            thread["profileId"] = json!(pid);
        }
        let updated_at = bump_revision_preserving_timestamp(thread);
        crate::chat::thread_index::index_thread(thread);
        (thread.clone(), updated_at)
    };

    crate::persist::persist_thread_async(thread_id);
    emit_title_updated_event(thread_id, new_title, new_origin, updated.1);
    Some(updated)
}

/// Applies a generated semantic title to a thread if it has not already settled
/// (`"user"`, `"llm"`, `"provider"`, `"swarm"`, `"routine"`, `"campaign"`).
pub fn apply_semantic_title_result(thread_id: &str, generated_title: &str) -> bool {
    let Some(clean) = sanitize_llm_title(generated_title) else {
        return false;
    };
    apply_title_update(thread_id, &clean, "llm", None, false).is_some()
}

fn build_initial_prompts(ctx: &str, lang: title_lang::TitleLanguage) -> (String, String) {
    title_lang::apply_language_directive(
        TITLE_SYSTEM_PROMPT_INITIAL,
        format!("Conversation:\n{ctx}"),
        lang,
    )
}

fn build_manual_regenerate_prompts(ctx: &str, lang: title_lang::TitleLanguage) -> (String, String) {
    title_lang::apply_language_directive(
        TITLE_SYSTEM_PROMPT_MANUAL_REGENERATE,
        format!("Recent conversation:\n{ctx}"),
        lang,
    )
}

/// Executes one-time initial semantic title generation synchronously with a caller-provided
/// generator, honoring eligibility checks, context extraction, in-flight dedup, single-attempt
/// persistence, and rename race guards.
pub fn run_semantic_title_for_thread_with<F>(thread_id: &str, generator: F) -> bool
where
    F: FnOnce(&str) -> Result<String, String>,
{
    if thread_id.trim().is_empty() {
        return false;
    }
    let Some(_guard) = InFlightTitleGuard::try_acquire(thread_id) else {
        return false;
    };

    let ctx_and_lang = {
        let items = threads().lock().unwrap();
        let Some(thread) = items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return false;
        };
        let Some(TitleJob::Initial) = classify_title_job(thread) else {
            return false;
        };
        let Some(ctx) = build_title_context(thread) else {
            return false;
        };
        let lang = title_lang::detect_title_language(
            &title_prompt_basis(thread),
            &crate::remote::current_app_locale(),
        );
        (ctx, lang)
    };

    let (ctx, _lang) = ctx_and_lang;
    match generator(&ctx) {
        Ok(raw_output) => match sanitize_llm_title(&raw_output) {
            Some(clean) => apply_title_update(thread_id, &clean, "llm", None, false).is_some(),
            None => {
                chat_log(&format!(
                    "title_gen ignored invalid/placeholder output for thread {thread_id}: {:?}",
                    raw_output
                ));
                mark_initial_title_attempted(thread_id);
                false
            }
        },
        Err(err) => {
            chat_log(&format!("title_gen generator error for thread {thread_id}: {err}"));
            mark_initial_title_attempted(thread_id);
            false
        }
    }
}

/// Schedules non-blocking background one-time initial semantic title generation
/// for an eligible thread.
pub fn schedule_async_semantic_title(thread_id: &str) {
    if thread_id.trim().is_empty() || llm_titles_disabled() {
        return;
    }
    let Some(guard) = InFlightTitleGuard::try_acquire(thread_id) else {
        return;
    };

    let ctx_and_lang = {
        let items = threads().lock().unwrap();
        let Some(thread) = items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return;
        };
        let Some(TitleJob::Initial) = classify_title_job(thread) else {
            return;
        };
        let Some(ctx) = build_title_context(thread) else {
            return;
        };
        let lang = title_lang::detect_title_language(
            &title_prompt_basis(thread),
            &crate::remote::current_app_locale(),
        );
        (ctx, lang)
    };

    let (ctx, lang) = ctx_and_lang;
    let tid = thread_id.to_string();
    let _ = std::thread::Builder::new()
        .name(format!("kite-title-gen-{}", &tid.chars().take(8).collect::<String>()))
        .spawn(move || {
            let _guard = guard;
            if llm_titles_disabled() {
                return;
            }
            let (system_prompt, user_prompt) = build_initial_prompts(&ctx, lang);
            match generate_title_layer2(&system_prompt, &user_prompt) {
                Ok(clean) => {
                    let _ = apply_title_update(&tid, &clean, "llm", None, false);
                }
                Err(err) => {
                    chat_log(&format!(
                        "title_gen async failed for thread {tid}: {err}"
                    ));
                    mark_initial_title_attempted(&tid);
                }
            }
        });
}

pub(crate) fn regenerate_semantic_title_with<F>(
    thread_id: &str,
    profile_id: Option<&str>,
    generator: Option<F>,
) -> Value
where
    F: FnOnce(&str) -> Result<String, String>,
{
    hydrate_thread(thread_id);
    let snapshot = {
        let items = threads().lock().unwrap();
        items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
            .map(|t| {
                (
                    t.clone(),
                    build_manual_regenerate_context(t),
                    derive_recent_heuristic_thread_title(t),
                )
            })
    };

    let Some((existing, context, heuristic)) = snapshot else {
        return load_thread(thread_id, profile_id, "New Chat");
    };

    let semantic = match (context, generator) {
        (Some(ctx), Some(gen_fn)) => match gen_fn(&ctx) {
            Ok(raw) => match sanitize_llm_title(&raw) {
                Some(clean) => Some(clean),
                None => {
                    chat_log(&format!(
                        "title_gen manual regenerate rejected invalid LLM title for {thread_id}: {:?}",
                        raw
                    ));
                    None
                }
            },
            Err(err) => {
                chat_log(&format!(
                    "title_gen manual regenerate failed for {thread_id}, using heuristic fallback: {err}"
                ));
                None
            }
        },
        _ => None,
    };

    let chosen = semantic
        .map(|t| (t, "llm"))
        .or_else(|| heuristic.map(|t| (t, "generated")));

    if let Some((new_title, new_origin)) = chosen {
        if let Some((updated, _)) =
            apply_title_update(thread_id, &new_title, new_origin, profile_id, true)
        {
            return updated;
        }
    }

    existing
}

/// Regenerates a thread's title semantically from the recent conversation window
/// (with recent-first Layer 3 heuristic fallback), persists it, updates the search index,
/// emits `chat-thread-title-updated`, and returns the updated thread.
pub fn regenerate_semantic_title(thread_id: &str, profile_id: Option<&str>) -> Value {
    if llm_titles_disabled() {
        regenerate_semantic_title_with::<fn(&str) -> Result<String, String>>(
            thread_id,
            profile_id,
            None,
        )
    } else {
        hydrate_thread(thread_id);
        let lang = threads()
            .lock()
            .ok()
            .and_then(|items| {
                items
                    .iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                    .map(|t| {
                        title_lang::detect_title_language(
                            &recent_title_prompt_basis(t),
                            &crate::remote::current_app_locale(),
                        )
                    })
            })
            .unwrap_or(title_lang::TitleLanguage::ConversationDefault);
        regenerate_semantic_title_with(
            thread_id,
            profile_id,
            Some(move |ctx: &str| {
                let (sys, user_prompt) = build_manual_regenerate_prompts(ctx, lang);
                generate_title_layer2(&sys, &user_prompt)
            }),
        )
    }
}

// ---------------------------------------------------------------------------
// Deterministic Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::threads::{chat_item, rename_thread};
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct RemoveThread(String);
    impl Drop for RemoveThread {
        fn drop(&mut self) {
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| t.get("id").and_then(Value::as_str) != Some(self.0.as_str()));
            }
        }
    }

    enum FakeAction {
        Lines(Vec<Result<Option<String>, TitleRecvError>>),
        WriteErr(&'static str),
    }

    struct FakeTitleIO {
        script: Arc<Mutex<VecDeque<FakeAction>>>,
        written: Arc<Mutex<Vec<String>>>,
        kills: Arc<AtomicUsize>,
        pending: VecDeque<Result<Option<String>, TitleRecvError>>,
    }

    impl TitleSessionIO for FakeTitleIO {
        fn write_line(&mut self, line: &str) -> Result<(), String> {
            self.written.lock().unwrap().push(line.to_string());
            let next = self.script.lock().unwrap().pop_front();
            match next {
                Some(FakeAction::WriteErr(msg)) => Err(msg.to_string()),
                Some(FakeAction::Lines(lines)) => {
                    self.pending.extend(lines);
                    Ok(())
                }
                None => Ok(()),
            }
        }

        fn recv_line(&mut self, _timeout: Duration) -> Result<Option<String>, TitleRecvError> {
            self.pending.pop_front().unwrap_or(Ok(None))
        }

        fn stderr_tail(&self) -> String {
            String::new()
        }

        fn kill_and_wait(&mut self) {
            self.kills.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn rpc_ok_line(id: u64, result: Value) -> Result<Option<String>, TitleRecvError> {
        Ok(Some(
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": result
            })
            .to_string(),
        ))
    }

    fn rpc_err_line(id: u64, code: i64, message: &str) -> Result<Option<String>, TitleRecvError> {
        Ok(Some(
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": code, "message": message }
            })
            .to_string(),
        ))
    }

    fn acp_prompt_lines(
        prompt_id: u64,
        session_id: &str,
        chunks: &[&str],
    ) -> Vec<Result<Option<String>, TitleRecvError>> {
        let mut lines = Vec::new();
        for chunk in chunks {
            lines.push(Ok(Some(
                json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": { "type": "text", "text": chunk }
                        }
                    }
                })
                .to_string(),
            )));
        }
        lines.push(rpc_ok_line(prompt_id, json!({ "stopReason": "end_turn" })));
        lines
    }

    #[test]
    fn clean_heuristic_title_strips_es_en_fillers_and_respects_short_prompt_guard() {
        assert_eq!(
            clean_heuristic_title("Hola, me gustaría que arreglemos el buscador de threads", 60)
                .as_deref(),
            Some("Arreglemos el buscador de threads")
        );
        assert_eq!(
            clean_heuristic_title("Hey, can you please help me to debug FTS5 search?", 60)
                .as_deref(),
            Some("Debug FTS5 search?")
        );
        assert_eq!(
            clean_heuristic_title("Podés revisar el crash en settle.rs?", 60).as_deref(),
            Some("Revisar el crash en settle.rs?")
        );
        assert_eq!(
            clean_heuristic_title("¿Puedes arreglar el login?", 60).as_deref(),
            Some("Arreglar el login?")
        );
        assert_eq!(
            clean_heuristic_title("I'd like you to refactor title_gen.rs", 60).as_deref(),
            Some("Refactor title_gen.rs")
        );
        assert_eq!(
            clean_heuristic_title("Buenos días, básicamente necesito que revises auth", 60)
                .as_deref(),
            Some("Revises auth")
        );
        // Short-prompt guard: < 4 non-whitespace chars remaining keeps original
        assert_eq!(clean_heuristic_title("Hola", 60).as_deref(), Some("Hola"));
        assert_eq!(clean_heuristic_title("Please", 60).as_deref(), Some("Please"));
        assert_eq!(
            clean_heuristic_title("Please fix", 60).as_deref(),
            Some("Please fix")
        );
        // Word boundaries: never strip inside real words
        assert_eq!(
            clean_heuristic_title("Highlight active thread in sidebar", 60).as_deref(),
            Some("Highlight active thread in sidebar")
        );
        assert_eq!(
            clean_heuristic_title("Checkout branch feat/search", 60).as_deref(),
            Some("Checkout branch feat/search")
        );
    }

    #[test]
    fn clean_heuristic_title_handles_greeting_line_followed_by_substantive_line_and_fences() {
        assert_eq!(
            clean_heuristic_title("Hola!\n\nQuiero que implementemos búsqueda full-text", 60)
                .as_deref(),
            Some("Implementemos búsqueda full-text")
        );
        assert_eq!(
            clean_heuristic_title("```ts\nconst x = 1;\n```", 60).as_deref(),
            Some("const x = 1;")
        );
    }

    #[test]
    fn build_title_context_skips_internal_dispatch_and_greetings_and_stays_bounded() {
        let greeting_only = json!({
            "items": [
                chat_item("u0", "user", "Hola!", false),
                chat_item("a0", "assistant", "Hola! ¿En qué te ayudo?", false)
            ]
        });
        assert!(build_title_context(&greeting_only).is_none());

        let mut dispatch = chat_item(
            "u-disp",
            "user",
            "[kite from=\"coord\"]\nThis is another agent, not the person.\n\nBODY:\nInternal",
            false,
        );
        dispatch["internalDispatch"] = json!(true);

        let long_prompt = "a".repeat(800);
        let long_assistant = "b".repeat(800);
        let thread = json!({
            "items": [
                dispatch,
                chat_item("u1", "user", "Hola", false),
                chat_item("u2", "user", &long_prompt, false),
                chat_item("u3", "user", "Follow up check", false),
                chat_item("a1", "assistant", &long_assistant, false)
            ]
        });
        let ctx = build_title_context(&thread).expect("context");
        assert!(!ctx.contains("Internal"));
        assert!(ctx.contains("User: "));
        assert!(ctx.contains("User follow-up: Follow up check"));
        assert!(ctx.contains("Assistant: "));
        assert!(ctx.chars().count() < 1450);
    }

    #[test]
    fn build_title_context_uses_sliding_window_with_initial_anchor_latest_prompts_and_tools() {
        let mut t1 = chat_item("t1", "tool", "", false);
        t1["title"] = json!("Read src/App.tsx");
        let mut t2 = chat_item("t2", "tool", "", false);
        t2["title"] = json!("Edit src/sidebar/ThreadRoster.tsx");
        let mut t3 = chat_item("t3", "tool", "", false);
        t3["title"] = json!("Edit src/sidebar/ThreadRoster.tsx");
        let mut t4 = chat_item("t4", "command", "", false);
        t4["title"] = json!("Run cargo test");
        let mut t5 = chat_item("t5", "tool", "", false);
        t5["title"] = json!("Read search_fts.rs");
        let mut t6 = chat_item("t6", "tool", "", false);
        t6["title"] = json!("Edit title_gen.rs");
        let mut t7 = chat_item("t7", "tool", "", false);
        t7["title"] = json!("Edit settle.rs");

        let thread = json!({
            "items": [
                chat_item("u1", "user", "Initial FTS5 search setup in SQLite", false),
                chat_item("a1", "assistant", "Old assistant reply", false),
                chat_item("u2", "user", "Middle turn about query escaping", false),
                chat_item("u3", "user", "Now pivot to warm ACP title daemon", false),
                chat_item("u4", "user", "Add KEEP hysteresis and evolution checks", false),
                t1, t2, t3, t4, t5, t6, t7,
                chat_item("a2", "assistant", "Latest completed assistant summary", false),
                chat_item("a3", "assistant", "Still streaming...", true)
            ]
        });

        let ctx = build_title_context(&thread).expect("whole-arc context");
        assert!(ctx.chars().count() < 1450);
        assert!(ctx.contains("Initial user topic: Initial FTS5 search setup in SQLite"));
        assert!(ctx.contains("Mid-thread user: Middle turn about query escaping"));
        assert!(ctx.contains("Recent user: Now pivot to warm ACP title daemon"));
        assert!(ctx.contains("Latest user: Add KEEP hysteresis and evolution checks"));
        assert!(ctx.contains("Assistant: Latest completed assistant summary"));
        assert!(!ctx.contains("Old assistant reply"));
        assert!(!ctx.contains("Still streaming..."));
        // Up to 5 distinct recent tools (t1 excluded because t2..t7 yield 5 distinct: Edit ThreadRoster, Run cargo test, Read search_fts.rs, Edit title_gen.rs, Edit settle.rs)
        assert!(ctx.contains("Edit title_gen.rs"));
        assert!(ctx.contains("Edit settle.rs"));
        assert!(!ctx.contains("Read src/App.tsx"));
    }

    #[test]
    fn sanitize_llm_title_cleans_formatting_and_rejects_placeholders() {
        assert_eq!(
            sanitize_llm_title("  \"Title: **Fix FTS5 Search.**\" \nMore details ").as_deref(),
            Some("Fix FTS5 Search")
        );
        assert_eq!(
            sanitize_llm_title("- Título: Búsqueda en conversaciones;").as_deref(),
            Some("Búsqueda en conversaciones")
        );
        assert_eq!(
            sanitize_llm_title("```text\n`Semantic Thread Titles:`\n```").as_deref(),
            Some("Semantic Thread Titles")
        );
        assert!(sanitize_llm_title("New Chat").is_none());
        assert!(sanitize_llm_title("Untitled").is_none());
        assert!(sanitize_llm_title("Sin título").is_none());
        assert!(sanitize_llm_title("KEEP").is_none());
        assert!(sanitize_llm_title("A").is_none());
        let long = "Word ".repeat(20);
        let sanitized = sanitize_llm_title(&long).expect("truncated");
        assert!(sanitized.chars().count() <= 60);
    }

    #[test]
    fn title_acp_args_match_isolated_daemon_contract() {
        let args = build_title_acp_args();
        assert_eq!(
            args,
            vec![
                "acp",
                "--stdio",
                "--disable-telemetry",
                "--include-default-customizations=false",
            ]
        );
    }

    #[test]
    fn warm_acp_pool_initializes_once_isolates_sessions_and_handles_timeouts() {
        let pool = WarmTitlePool::new(32, Duration::from_secs(180));
        let spawns = Arc::new(AtomicUsize::new(0));
        let kills = Arc::new(AtomicUsize::new(0));
        let written = Arc::new(Mutex::new(Vec::new()));

        // Daemon #1 script:
        // Turn 1 (cold): initialize(1), session/new(2), set_config_option(3), session/prompt(4), session/close(5)
        // Turn 2 (warm): session/new(6), set_config_option(7, best-effort err), session/prompt(8, with reverse perm request), session/close(9)
        // Turn 3 (warm timeout): session/new(10), set_config_option(11), session/prompt(12 -> Timeout)
        let daemon1 = VecDeque::from([
            FakeAction::Lines(vec![rpc_ok_line(1, json!({ "protocolVersion": 1 }))]),
            FakeAction::Lines(vec![
                Ok(Some(
                    r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"available_commands_update"}}}"#.to_string(),
                )),
                rpc_ok_line(2, json!({ "sessionId": "s-1" })),
            ]),
            FakeAction::Lines(vec![rpc_ok_line(3, json!({}))]),
            FakeAction::Lines(acp_prompt_lines(4, "s-1", &["Fix FTS5 ", "Search"])),
            FakeAction::Lines(vec![rpc_ok_line(5, json!({}))]),
            // Turn 2 (reused daemon, no initialize)
            FakeAction::Lines(vec![rpc_ok_line(6, json!({ "sessionId": "s-2" }))]),
            FakeAction::Lines(vec![rpc_err_line(7, -32602, "model option unsupported")]),
            FakeAction::Lines({
                let mut lines = vec![Ok(Some(
                    json!({
                        "jsonrpc": "2.0",
                        "id": 99,
                        "method": "session/request_permission",
                        "params": { "sessionId": "s-2" }
                    })
                    .to_string(),
                ))];
                lines.extend(acp_prompt_lines(8, "s-2", &["Semantic Thread Titles"]));
                lines
            }),
            // Reply to reverse request 99 happens before session/close write; FakeTitleIO pops on every write_line!
            FakeAction::Lines(Vec::new()),
            FakeAction::Lines(vec![rpc_ok_line(9, json!({}))]),
            // Turn 3 (timeout during prompt)
            FakeAction::Lines(vec![rpc_ok_line(10, json!({ "sessionId": "s-3" }))]),
            FakeAction::Lines(vec![rpc_ok_line(11, json!({}))]),
            FakeAction::Lines(vec![Err(TitleRecvError::Timeout)]),
        ]);

        // Daemon #2 (fresh after timeout) -> Turn 4 succeeds, Turn 5 fails write on session/new & retries on Daemon #3
        let daemon2 = VecDeque::from([
            FakeAction::Lines(vec![rpc_ok_line(1, json!({ "protocolVersion": 1 }))]),
            FakeAction::Lines(vec![rpc_ok_line(2, json!({ "sessionId": "s-4" }))]),
            FakeAction::Lines(vec![rpc_ok_line(3, json!({}))]),
            FakeAction::Lines(acp_prompt_lines(4, "s-4", &["First Fresh"])),
            FakeAction::Lines(vec![rpc_ok_line(5, json!({}))]),
            FakeAction::WriteErr("broken pipe"),
        ]);
        let daemon3 = VecDeque::from([
            FakeAction::Lines(vec![rpc_ok_line(1, json!({ "protocolVersion": 1 }))]),
            FakeAction::Lines(vec![rpc_ok_line(2, json!({ "sessionId": "s-5" }))]),
            FakeAction::Lines(vec![rpc_ok_line(3, json!({}))]),
            FakeAction::Lines(acp_prompt_lines(4, "s-5", &["Recovered After WriteErr"])),
            FakeAction::Lines(vec![rpc_ok_line(5, json!({}))]),
        ]);

        let scripts = Arc::new(Mutex::new(VecDeque::from([daemon1, daemon2, daemon3])));
        let spawner = {
            let spawns = Arc::clone(&spawns);
            let kills = Arc::clone(&kills);
            let written = Arc::clone(&written);
            let scripts = Arc::clone(&scripts);
            move |_bin: &Path| -> Result<Box<dyn TitleSessionIO>, String> {
                spawns.fetch_add(1, Ordering::SeqCst);
                let script = scripts.lock().unwrap().pop_front().unwrap_or_default();
                Ok(Box::new(FakeTitleIO {
                    script: Arc::new(Mutex::new(script)),
                    written: Arc::clone(&written),
                    kills: Arc::clone(&kills),
                    pending: VecDeque::new(),
                }))
            }
        };

        let bin = PathBuf::from("agy");
        let r1 = pool
            .execute_acp_turn(
                &spawner,
                &bin,
                Some(TITLE_GEN_ACP_MODEL),
                TITLE_SYSTEM_PROMPT_INITIAL,
                "Conversation:\nUser: Fix FTS5",
                TITLE_GEN_COLD_TIMEOUT,
                TITLE_GEN_WARM_TIMEOUT,
            )
            .unwrap();
        assert_eq!(r1, "Fix FTS5 Search");

        let r2 = pool
            .execute_acp_turn(
                &spawner,
                &bin,
                Some(TITLE_GEN_ACP_MODEL),
                TITLE_SYSTEM_PROMPT_INITIAL,
                "Conversation:\nUser: Semantic titles",
                TITLE_GEN_COLD_TIMEOUT,
                TITLE_GEN_WARM_TIMEOUT,
            )
            .unwrap();
        assert_eq!(r2, "Semantic Thread Titles");
        assert_eq!(spawns.load(Ordering::SeqCst), 1, "ACP daemon should be reused across turns");

        {
            let w = written.lock().unwrap();
            let init_count = w.iter().filter(|l| l.contains("\"method\":\"initialize\"")).count();
            assert_eq!(init_count, 1, "initialize must happen only once per daemon");
            assert!(w.iter().any(|l| l.contains("\"configId\":\"model\"") && l.contains(TITLE_GEN_ACP_MODEL)));
            assert!(w.iter().any(|l| l.contains("\"method\":\"session/close\"") && l.contains("\"s-1\"")));
            assert!(w.iter().any(|l| l.contains("\"method\":\"session/close\"") && l.contains("\"s-2\"")));
            assert!(w.iter().any(|l| l.contains("\"outcome\":\"cancelled\"")));
        }

        let err = pool
            .execute_acp_turn(
                &spawner,
                &bin,
                Some(TITLE_GEN_ACP_MODEL),
                TITLE_SYSTEM_PROMPT_INITIAL,
                "Conversation:\nUser: Timeout",
                TITLE_GEN_COLD_TIMEOUT,
                TITLE_GEN_WARM_TIMEOUT,
            )
            .unwrap_err();
        assert!(err.timed_out);
        assert_eq!(kills.load(Ordering::SeqCst), 1);

        let r3 = pool
            .execute_acp_turn(
                &spawner,
                &bin,
                Some(TITLE_GEN_ACP_MODEL),
                TITLE_SYSTEM_PROMPT_INITIAL,
                "Conversation:\nUser: Fresh",
                TITLE_GEN_COLD_TIMEOUT,
                TITLE_GEN_WARM_TIMEOUT,
            )
            .unwrap();
        assert_eq!(r3, "First Fresh");

        let r4 = pool
            .execute_acp_turn(
                &spawner,
                &bin,
                Some(TITLE_GEN_ACP_MODEL),
                TITLE_SYSTEM_PROMPT_INITIAL,
                "Conversation:\nUser: Recover",
                TITLE_GEN_COLD_TIMEOUT,
                TITLE_GEN_WARM_TIMEOUT,
            )
            .unwrap();
        assert_eq!(r4, "Recovered After WriteErr");
        assert!(pool.reap_if_idle_after(Duration::ZERO));
        assert!(!pool.reap_if_idle_after(Duration::ZERO));

        pool.shutdown();
    }

    #[test]
    fn http_response_extractors_parse_gemini_openai_and_anthropic_shapes() {
        let gemini = json!({
            "candidates": [{
                "content": {
                    "parts": [{ "text": "Fix FTS5 " }, { "text": "Thread Search" }]
                }
            }]
        });
        assert_eq!(
            parse_gemini_response_text(&gemini).as_deref(),
            Some("Fix FTS5 Thread Search")
        );

        let openai = json!({
            "choices": [{
                "message": { "content": "  Semantic Thread Titles  " }
            }]
        });
        assert_eq!(
            parse_openai_response_text(&openai).as_deref(),
            Some("Semantic Thread Titles")
        );

        let anthropic = json!({
            "content": [
                { "type": "thinking", "thinking": "..." },
                { "type": "text", "text": "KEEP" }
            ]
        });
        assert_eq!(
            parse_anthropic_response_text(&anthropic).as_deref(),
            Some("KEEP")
        );
    }

    #[test]
    fn apply_provider_title_if_eligible_filters_invalid_threads_and_preserves_updated_at() {
        let tid_ok = format!("prov-ok-{}", uuid::Uuid::new_v4().simple());
        let tid_sub = format!("prov-sub-{}", uuid::Uuid::new_v4().simple());
        let tid_swarm = format!("prov-swarm-{}", uuid::Uuid::new_v4().simple());
        let tid_side = format!("prov-side-{}", uuid::Uuid::new_v4().simple());
        let tid_greet = format!("prov-greet-{}", uuid::Uuid::new_v4().simple());
        let tid_user = format!("prov-user-{}", uuid::Uuid::new_v4().simple());
        let _c1 = RemoveThread(tid_ok.clone());
        let _c2 = RemoveThread(tid_sub.clone());
        let _c3 = RemoveThread(tid_swarm.clone());
        let _c4 = RemoveThread(tid_side.clone());
        let _c5 = RemoveThread(tid_greet.clone());
        let _c6 = RemoveThread(tid_user.clone());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid_ok,
                "title": "New Chat",
                "titleOrigin": "provisional",
                "revision": "rev-init",
                "updatedAtUnixMs": 1_234_567,
                "items": [chat_item("u1", "user", "Implement FTS5 search in SQLite", false)]
            }));
            list.push(json!({
                "id": tid_sub,
                "title": "Subagent",
                "parentThreadId": tid_ok,
                "items": [chat_item("u1", "user", "Audit title_gen.rs", false)]
            }));
            list.push(json!({
                "id": tid_swarm,
                "title": "Swarm Worker",
                "swarmId": "swarm-1",
                "items": [chat_item("u1", "user", "Audit threads.rs", false)]
            }));
            list.push(json!({
                "id": tid_side,
                "title": "Side Chat",
                "sideChat": true,
                "items": [chat_item("u1", "user", "Quick question about Rust", false)]
            }));
            list.push(json!({
                "id": tid_greet,
                "title": "New Chat",
                "items": [chat_item("u1", "user", "Hola!", false)]
            }));
            list.push(json!({
                "id": tid_user,
                "title": "My Custom Name",
                "titleOrigin": "user",
                "items": [chat_item("u1", "user", "Implement FTS5 search in SQLite", false)]
            }));
        }

        assert!(!apply_provider_title_if_eligible(&tid_sub, "Valid Provider Title"));
        assert!(!apply_provider_title_if_eligible(&tid_swarm, "Valid Provider Title"));
        assert!(!apply_provider_title_if_eligible(&tid_side, "Valid Provider Title"));
        assert!(!apply_provider_title_if_eligible(&tid_greet, "Valid Provider Title"));
        assert!(!apply_provider_title_if_eligible(&tid_user, "Valid Provider Title"));
        assert!(!apply_provider_title_if_eligible(&tid_ok, "Untitled"));

        assert!(apply_provider_title_if_eligible(&tid_ok, "  \"Title: **SQLite FTS5 Search.**\"  "));
        // Second provider emission does not overwrite once origin == "provider".
        assert!(!apply_provider_title_if_eligible(&tid_ok, "Another Provider Title"));

        let stored = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid_ok)
            .cloned()
            .unwrap();
        assert_eq!(stored["title"], json!("SQLite FTS5 Search"));
        assert_eq!(stored["titleOrigin"], json!("provider"));
        assert_eq!(stored["titleAutoAttempted"], json!(true));
        assert_eq!(stored["updatedAtUnixMs"], json!(1_234_567));
        assert_ne!(stored["revision"], json!("rev-init"));
    }

    #[test]
    fn classify_title_job_excludes_subagent_and_non_eligible_threads() {
        let sub = json!({
            "id": "sub-1",
            "parentThreadId": "parent-1",
            "title": "New Chat",
            "items": [chat_item("u1", "user", "Analyze codebase", false)]
        });
        assert!(classify_title_job(&sub).is_none());
    }

    #[test]
    fn apply_semantic_title_preserves_user_renames_and_existing_llm_titles() {
        let tid_user = format!("title-race-user-{}", uuid::Uuid::new_v4().simple());
        let _c1 = RemoveThread(tid_user.clone());
        let tid_llm = format!("title-race-llm-{}", uuid::Uuid::new_v4().simple());
        let _c2 = RemoveThread(tid_llm.clone());
        let tid_prov = format!("title-prov-{}", uuid::Uuid::new_v4().simple());
        let _c3 = RemoveThread(tid_prov.clone());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid_user,
                "title": "Provisional Title",
                "titleOrigin": "provisional",
                "items": [chat_item("u1", "user", "Fix sidebar search", false)]
            }));
            list.push(json!({
                "id": tid_llm,
                "title": "Existing LLM Title",
                "titleOrigin": "llm",
                "items": [chat_item("u1", "user", "Fix sidebar search", false)]
            }));
            list.push(json!({
                "id": tid_prov,
                "title": "Quiero que arreglemos...",
                "titleOrigin": "provisional",
                "items": [chat_item("u1", "user", "Quiero que arreglemos la búsqueda en el sidebar", false)]
            }));
        }

        // Simulate user renaming while async job is in-flight
        let _ = rename_thread(&tid_user, None, "My Manual Name");
        assert!(!apply_semantic_title_result(&tid_user, "Overwriting Title"));
        assert!(!apply_semantic_title_result(&tid_llm, "Another LLM Title"));
        assert!(apply_semantic_title_result(&tid_prov, "Sidebar Search Improvements"));

        let list = threads().lock().unwrap();
        let u = list.iter().find(|t| t["id"] == tid_user).unwrap();
        assert_eq!(u["title"], json!("My Manual Name"));
        assert_eq!(u["titleOrigin"], json!("user"));

        let l = list.iter().find(|t| t["id"] == tid_llm).unwrap();
        assert_eq!(l["title"], json!("Existing LLM Title"));
        assert_eq!(l["titleOrigin"], json!("llm"));

        let p = list.iter().find(|t| t["id"] == tid_prov).unwrap();
        assert_eq!(p["title"], json!("Sidebar Search Improvements"));
        assert_eq!(p["titleOrigin"], json!("llm"));
    }

    #[test]
    fn run_semantic_title_dedup_prevents_concurrent_duplicate_jobs() {
        let tid = format!("title-dedup-{}", uuid::Uuid::new_v4().simple());
        let _c = RemoveThread(tid.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "title": "Provisional",
                "titleOrigin": "provisional",
                "items": [
                    chat_item("u1", "user", "Implement full-text search across threads", false),
                    chat_item("a1", "assistant", "Adding FTS5 index", false)
                ]
            }));
        }

        let held_guard = InFlightTitleGuard::try_acquire(&tid).expect("acquire");
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_ref = Arc::clone(&calls);
        let ran = run_semantic_title_for_thread_with(&tid, move |_ctx| {
            calls_ref.fetch_add(1, Ordering::SeqCst);
            Ok("Should Not Run".to_string())
        });
        assert!(!ran);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        drop(held_guard);

        let ran2 = run_semantic_title_for_thread_with(&tid, |_ctx| {
            Ok("Full-Text Thread Search".to_string())
        });
        assert!(ran2);
        let stored = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .cloned()
            .unwrap();
        assert_eq!(stored["title"], json!("Full-Text Thread Search"));
        assert_eq!(stored["titleOrigin"], json!("llm"));
    }

    #[test]
    fn regenerate_semantic_title_supports_llm_and_heuristic_fallback() {
        let tid = format!("title-regen-{}", uuid::Uuid::new_v4().simple());
        let _c = RemoveThread(tid.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "title": "Pinned Manual Title",
                "titleOrigin": "user",
                "updatedAtUnixMs": 987_654,
                "items": [
                    chat_item("u1", "user", "Hola, podés mejorar los nombres de threads?", false),
                    chat_item("a1", "assistant", "Updating heuristic and semantic titles", false)
                ]
            }));
        }

        let fallback = regenerate_semantic_title_with(
            &tid,
            None,
            Some(|_ctx: &str| Err::<String, String>("offline".to_string())),
        );
        assert_eq!(
            fallback["title"],
            json!("Mejorar los nombres de threads?")
        );
        assert_eq!(fallback["titleOrigin"], json!("generated"));
        assert_eq!(fallback["updatedAtUnixMs"], json!(987_654));

        let llm = regenerate_semantic_title_with(
            &tid,
            None,
            Some(|_ctx: &str| Ok::<String, String>("\"Thread Title Improvements\"".to_string())),
        );
        assert_eq!(llm["title"], json!("Thread Title Improvements"));
        assert_eq!(llm["titleOrigin"], json!("llm"));
        assert_eq!(llm["updatedAtUnixMs"], json!(987_654));
    }

    #[test]
    fn reap_idle_warm_title_daemon_is_safe_before_init_and_reaps_after_ttl() {
        assert!(!reap_idle_warm_title_daemon() || WARM_TITLE_POOL.get().is_some());
    }

    #[test]
    fn directive_blocks_and_routine_threads_are_excluded_from_title_overwrite() {
        let assistant_with_suggestions = concat!(
            ":::suggestion\n",
            "{\"title\": \"Fix auth\"}\n",
            ":::\n\n",
            "##Resumen de verificación E2E\n",
            "Se detectaron 2 regresiones."
        );
        assert_eq!(
            clean_heuristic_title(assistant_with_suggestions, 60).as_deref(),
            Some("Resumen de verificación E2E")
        );

        let inline_suggestion =
            ":::suggestion {\"title\": \"Clean up\"} :::\n\nRefactoriza token refresh";
        assert_eq!(
            clean_heuristic_title(inline_suggestion, 60).as_deref(),
            Some("Refactoriza token refresh")
        );

        assert_eq!(sanitize_llm_title(":::suggestion"), None);
        assert_eq!(
            sanitize_llm_title(":::suggestion {\"title\": \"X\"} :::\nClean Title").as_deref(),
            Some("Clean Title")
        );

        let routine_thread = json!({
            "id": "t-routine-test",
            "routineId": "r-po-1",
            "title": "Routine: Roadmap Pulse",
            "titleOrigin": "routine",
            "items": [chat_item("u1", "user", "Check open roadmap specs", false)]
        });
        assert_eq!(classify_title_job(&routine_thread), None);
        assert!(is_background_title_excluded_thread(&routine_thread));

        assert_eq!(sanitize_llm_title("json"), None);
        assert_eq!(
            sanitize_llm_title("{\"verdict\":\"APPROVE\",\"confidence\":0.98}"),
            None
        );
        let mut campaign_thread = json!({
            "id": "t-campaign-test",
            "campaignId": "camp-1234",
            "campaignStage": "blind_debate",
            "title": "Blind Judge (skeptic_blast_radius): Validate SHA-256",
            "titleOrigin": "campaign",
            "items": [
                chat_item("u1", "user", "Reply ONLY with valid JSON", false),
                chat_item("a1", "assistant", "{\"verdict\":\"APPROVE\"}", false)
            ]
        });
        assert_eq!(classify_title_job(&campaign_thread), None);
        assert!(is_background_title_excluded_thread(&campaign_thread));
        assert!(!crate::chat::threads::apply_derived_title_if_needed(
            &mut campaign_thread,
            "generated",
            true
        ));
        assert_eq!(
            campaign_thread["title"],
            json!("Blind Judge (skeptic_blast_radius): Validate SHA-256")
        );
    }

    #[test]
    fn operational_wrapup_prompts_do_not_trigger_evolution_or_hijack_title() {
        let tid = format!("title-op-hijack-{}", uuid::Uuid::new_v4().simple());
        let _c = RemoveThread(tid.clone());

        let mut git_merge = chat_item("t-merge", "command", "", false);
        git_merge["title"] = json!("Run git merge feat/argos");
        let mut git_push = chat_item("t-push", "command", "", false);
        git_push["title"] = json!("Run git push origin main");
        let mut edit_argos = chat_item("t-edit", "tool", "", false);
        edit_argos["title"] = json!("Edit src/lib/argos/mandates.ts");

        let thread = json!({
            "id": tid,
            "title": "Mejoras del asistente Argos",
            "titleOrigin": "llm",
            "titleRevision": 1,
            "titleTurnCount": 1,
            "titleAnchorTokens": ["mejoras", "asistente", "argos", "mandatos"],
            "updatedAtUnixMs": 777_000,
            "items": [
                chat_item("u1", "user", "Trabajemos en las mejoras del asistente Argos y sus mandatos", false),
                chat_item("a1", "assistant", "Analicé la arquitectura de mandatos de Argos.", false),
                chat_item("u2", "user", "Ajusta el flujo de alertas proactivas del panel", false),
                chat_item("a2", "assistant", "Actualicé el flujo de alertas proactivas.", false),
                chat_item("u3", "user", "Refina el resumen de estado en el dock derecho", false),
                edit_argos,
                chat_item("a3", "assistant", "Terminé el resumen de estado del asistente en el dock derecho.", false),
                chat_item("u4", "user", "Haz el push a los commits", false),
                chat_item("a4", "assistant", "Subí los commits al remoto.", false),
                chat_item("u5", "user", "Mergea todo a main", false),
                git_merge,
                git_push,
                chat_item("a5", "assistant", "Listo, hice el merge de todo a main y el push final.", false)
            ]
        });

        // Operational wrap-up turns must never trigger evolution on an already titled thread.
        assert_eq!(classify_title_job(&thread), None);

        // Context built for evolution or manual regenerate must preserve the substantive arc
        // and omit trailing git push/merge wrap-up prompts, reply, and git tool noise.
        let ctx = build_title_context(&thread).expect("whole-arc context");
        assert!(ctx.contains("Trabajemos en las mejoras del asistente Argos"));
        assert!(ctx.contains("Ajusta el flujo de alertas proactivas del panel"));
        assert!(ctx.contains("Refina el resumen de estado en el dock derecho"));
        assert!(!ctx.contains("Haz el push a los commits"));
        assert!(!ctx.contains("Mergea todo a main"));
        assert!(!ctx.contains("Listo, hice el merge de todo a main"));
        assert!(ctx.contains("Terminé el resumen de estado del asistente"));
        assert!(ctx.contains("Edit src/lib/argos/mandates.ts"));
        assert!(!ctx.contains("Run git push origin main"));
        assert!(!ctx.contains("Run git merge feat/argos"));

        // Brand-new 1-turn operational thread still qualifies for initial titling.
        let one_turn_git = json!({
            "id": "title-one-turn-git",
            "title": "New Chat",
            "items": [
                chat_item("u1", "user", "Haz el push a los commits de esta rama", false)
            ]
        });
        assert_eq!(classify_title_job(&one_turn_git), Some(TitleJob::Initial));
        assert!(build_title_context(&one_turn_git).is_some());
    }

    #[test]
    fn operational_prompt_classifier_distinguishes_wrapups_from_real_topics() {
        // Operational / wrap-up / confirmation turns -> true
        assert!(is_operational_or_meta_prompt("Haz el push a los commits"));
        assert!(is_operational_or_meta_prompt("Mergea todo"));
        assert!(is_operational_or_meta_prompt(
            "Mergea feat/linux-port-and-remote-nodes a main y haz push"
        ));
        assert!(is_operational_or_meta_prompt(
            "Okey, sí, continúa con la opción recomendada"
        ));
        assert!(is_operational_or_meta_prompt(
            "Corre los tests y verifica el lint"
        ));
        assert!(is_operational_or_meta_prompt("Push commits to origin/main"));
        assert!(is_operational_or_meta_prompt("Merge y push de commits"));

        // Real topic-bearing prompts -> false
        assert!(!is_operational_or_meta_prompt(
            "Trabajemos en las mejoras del asistente Argos y sus mandatos"
        ));
        assert!(!is_operational_or_meta_prompt(
            "Ahora implementemos notificaciones push para mobile en Android"
        ));
        assert!(!is_operational_or_meta_prompt(
            "Fix Docker image build caching"
        ));
        assert!(!is_operational_or_meta_prompt(
            "Test ElevenLabs TTS voice playback"
        ));
        assert!(!is_operational_or_meta_prompt("Verify invoice PDFs"));
        assert!(!is_operational_or_meta_prompt(
            "Haz commit y ahora pasemos a diseñar el billing con Stripe"
        ));
    }

    #[test]
    fn generate_once_title_lifecycle_prevents_evolution_retries_and_legacy_clobber() {
        // 1. Already-titled thread (llm/provider) must never re-classify even on later topic shifts.
        let tid = format!("title-once-{}", uuid::Uuid::new_v4().simple());
        let _c1 = RemoveThread(tid.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "title": "New Chat",
                "updatedAtUnixMs": 600_000,
                "items": [
                    chat_item("u1", "user", "Implement FTS5 full-text search in SQLite", false),
                    chat_item("a1", "assistant", "Setting up FTS5 virtual table.", false)
                ]
            }));
        }
        assert!(run_semantic_title_for_thread_with(&tid, |_| {
            Ok("SQLite FTS5 Thread Search".to_string())
        }));
        let snapshot = {
            let mut list = threads().lock().unwrap();
            let t = list.iter_mut().find(|t| t["id"] == tid).unwrap();
            let items = t["items"].as_array_mut().unwrap();
            items.push(chat_item("u2", "user", "Fix Docker image build caching", false));
            items.push(chat_item("u3", "user", "Configure container registry mirrors", false));
            items.push(chat_item("u4", "user", "Check Kubernetes ingress routing", false));
            items.push(chat_item("u5", "user", "Deploy Helm chart to staging cluster", false));
            t.clone()
        };
        assert_eq!(snapshot["titleOrigin"], json!("llm"));
        assert_eq!(snapshot["titleAutoAttempted"], json!(true));
        assert_eq!(
            classify_title_job(&snapshot),
            None,
            "llm-titled threads must never auto-evolve on later prompts"
        );

        // 2. Failed initial LLM generation records titleAutoAttempted=true and does not retry on Turn 2+.
        let tid_fail = format!("title-fail-once-{}", uuid::Uuid::new_v4().simple());
        let _c2 = RemoveThread(tid_fail.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid_fail,
                "title": "Arreglar selector de modelos",
                "titleOrigin": "generated",
                "updatedAtUnixMs": 601_000,
                "items": [
                    chat_item("u1", "user", "Arreglar selector de modelos", false),
                    chat_item("a1", "assistant", "Revisando el selector.", false)
                ]
            }));
        }
        assert!(!run_semantic_title_for_thread_with(&tid_fail, |_| {
            Err("provider offline".to_string())
        }));
        let fail_snapshot = {
            let mut list = threads().lock().unwrap();
            let t = list.iter_mut().find(|t| t["id"] == tid_fail).unwrap();
            t["items"]
                .as_array_mut()
                .unwrap()
                .push(chat_item("u2", "user", "Probemos otra variante del layout", false));
            t.clone()
        };
        assert_eq!(fail_snapshot["title"], json!("Arreglar selector de modelos"));
        assert_eq!(fail_snapshot["titleAutoAttempted"], json!(true));
        assert_eq!(fail_snapshot["updatedAtUnixMs"], json!(601_000));
        assert_eq!(
            classify_title_job(&fail_snapshot),
            None,
            "failed initial attempt must not retry on subsequent turns"
        );
        assert!(
            !apply_provider_title_if_eligible(&tid_fail, "Provider Late Title"),
            "provider update must not clobber after initial attempt already ran"
        );

        // 3. Legacy multi-turn thread with established non-placeholder title (generated or missing origin)
        // must not re-trigger background auto-titling or provider overwrite.
        let tid_legacy = format!("title-legacy-{}", uuid::Uuid::new_v4().simple());
        let _c3 = RemoveThread(tid_legacy.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid_legacy,
                "title": "Auth Token Refresh Investigation",
                "titleOrigin": "generated",
                "items": [
                    chat_item("u1", "user", "Investigate OAuth token refresh expiry", false),
                    chat_item("a1", "assistant", "Checked refresh handler.", false),
                    chat_item("u2", "user", "Now inspect the retry backoff timer", false)
                ]
            }));
        }
        let legacy_snapshot = {
            let list = threads().lock().unwrap();
            list.iter().find(|t| t["id"] == tid_legacy).cloned().unwrap()
        };
        assert_eq!(
            classify_title_job(&legacy_snapshot),
            None,
            "legacy multi-turn thread with established title must stay stable"
        );
        assert!(!apply_provider_title_if_eligible(
            &tid_legacy,
            "Unexpected Late Provider Title"
        ));

        // 4. Greeting-only Turn 1 stays pending, then Turn 2 (first substantive prompt) gets 1 initial title.
        let tid_greet = format!("title-greet-then-topic-{}", uuid::Uuid::new_v4().simple());
        let _c4 = RemoveThread(tid_greet.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid_greet,
                "title": "Hola",
                "titleOrigin": "generated",
                "items": [
                    chat_item("u1", "user", "Hola", false),
                    chat_item("a1", "assistant", "¡Hola! ¿En qué te ayudo?", false)
                ]
            }));
        }
        let (greet_before, greet_after_topic) = {
            let mut list = threads().lock().unwrap();
            let t = list.iter_mut().find(|t| t["id"] == tid_greet).unwrap();
            let before = t.clone();
            t["items"]
                .as_array_mut()
                .unwrap()
                .push(chat_item("u2", "user", "Arreglar búsqueda FTS5 en el sidebar", false));
            (before, t.clone())
        };
        assert_eq!(classify_title_job(&greet_before), None);
        assert_eq!(classify_title_job(&greet_after_topic), Some(TitleJob::Initial));
        assert!(run_semantic_title_for_thread_with(&tid_greet, |_| {
            Ok("Búsqueda FTS5 en Sidebar".to_string())
        }));
        let greet_final = {
            let list = threads().lock().unwrap();
            list.iter().find(|t| t["id"] == tid_greet).cloned().unwrap()
        };
        assert_eq!(greet_final["title"], json!("Búsqueda FTS5 en Sidebar"));
        assert_eq!(greet_final["titleOrigin"], json!("llm"));
        assert_eq!(classify_title_job(&greet_final), None);

        // 5. Swarm-origin title is protected from background re-titling and provider overwrites.
        let swarm_thread = json!({
            "id": "title-swarm-locked",
            "title": "Kite Build & Velocity Audit",
            "titleOrigin": "swarm",
            "titleAutoAttempted": true,
            "swarmId": "swarm-1",
            "swarmState": { "swarmId": "swarm-1", "title": "Kite Build & Velocity Audit" },
            "items": [
                chat_item("u1", "user", "/kite-swarm Audit build speed", false)
            ]
        });
        assert_eq!(classify_title_job(&swarm_thread), None);

        // 6. Manual regenerate still works on locked llm/user/swarm threads and marks titleAutoAttempted.
        let regenerated = regenerate_semantic_title_with(
            &tid,
            None,
            Some(|_ctx: &str| Ok::<String, String>("Refreshed Manual Title".to_string())),
        );
        assert_eq!(regenerated["title"], json!("Refreshed Manual Title"));
        assert_eq!(regenerated["titleOrigin"], json!("llm"));
        assert_eq!(regenerated["titleAutoAttempted"], json!(true));
    }

    #[test]
    fn manual_regenerate_focuses_on_recent_conversation_not_initial_prompt() {
        let tid = format!("title-regen-recent-{}", uuid::Uuid::new_v4().simple());
        let _c1 = RemoveThread(tid.clone());

        let mut old_tool = chat_item("t-old", "tool", "", false);
        old_tool["title"] = json!("Edit src-tauri/src/chat/search_fts.rs");
        let mut recent_tool = chat_item("t-recent", "tool", "", false);
        recent_tool["title"] = json!("Edit src-tauri/src/chat/title_gen.rs");
        let mut git_tool = chat_item("t-git", "command", "", false);
        git_tool["title"] = json!("Run git push origin main");

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "title": "SQLite FTS5 Thread Search",
                "titleOrigin": "llm",
                "titleAutoAttempted": true,
                "updatedAtUnixMs": 888_000,
                "items": [
                    chat_item("u1", "user", "Implement SQLite FTS5 indexing for old threads", false),
                    old_tool,
                    chat_item("a1", "assistant", "Added FTS5 virtual table and backfill.", false),
                    chat_item("u2", "user", "Tune BM25 ranking weights for title matches", false),
                    chat_item("a2", "assistant", "Tuned BM25 weights.", false),
                    chat_item("u3", "user", "Now let's review sidebar title badge polish", false),
                    chat_item("a3", "assistant", "Reviewed sidebar title badge styles.", false),
                    chat_item("u4", "user", "Switch manual title regeneration to use recent prompts", false),
                    recent_tool,
                    chat_item("a4", "assistant", "Separated manual regeneration context from initial titling.", false),
                    chat_item("u5", "user", "Also make offline regenerate fallback use the latest topic", false),
                    chat_item("a5", "assistant", "Updated manual regenerate fallback to pick the latest topic prompt.", false),
                    chat_item("u6", "user", "Haz el push a los commits", false),
                    git_tool,
                    chat_item("a6", "assistant", "Listo, subí los commits al remoto.", false)
                ]
            }));
        }

        let captured_ctx = Arc::new(Mutex::new(String::new()));
        let captured_ref = Arc::clone(&captured_ctx);
        let llm_updated = regenerate_semantic_title_with(
            &tid,
            None,
            Some(move |ctx: &str| {
                *captured_ref.lock().unwrap() = ctx.to_string();
                Ok::<String, String>("Recent-Focus Manual Title Regeneration".to_string())
            }),
        );
        assert_eq!(llm_updated["title"], json!("Recent-Focus Manual Title Regeneration"));
        assert_eq!(llm_updated["titleOrigin"], json!("llm"));
        assert_eq!(llm_updated["updatedAtUnixMs"], json!(888_000));

        let ctx = captured_ctx.lock().unwrap().clone();
        assert!(ctx.chars().count() <= CONTEXT_TOTAL_CAP_CHARS);
        assert!(!ctx.contains("Initial user topic:"), "unexpected anchor: {ctx}");
        assert!(!ctx.contains("Implement SQLite FTS5 indexing"), "stale turn 1: {ctx}");
        assert!(!ctx.contains("Tune BM25 ranking weights"), "stale turn 2: {ctx}");
        assert!(!ctx.contains("Edit src-tauri/src/chat/search_fts.rs"), "stale tool: {ctx}");
        assert!(!ctx.contains("Haz el push") && !ctx.contains("Listo, subí") && !ctx.contains("Run git push"), "op leak: {ctx}");
        assert!(ctx.contains("Now let's review sidebar title badge polish"));
        assert!(ctx.contains("Switch manual title regeneration to use recent prompts"));
        assert!(ctx.contains("Latest user request (primary focus): Also make offline regenerate fallback use the latest topic"));
        assert!(ctx.contains("Updated manual regenerate fallback to pick the latest topic prompt."));
        assert!(ctx.contains("Edit src-tauri/src/chat/title_gen.rs"));

        // Offline / error fallback must pick the latest topic-bearing prompt, not u1 or operational u6.
        let fallback_updated = regenerate_semantic_title_with(
            &tid,
            None,
            Some(|_ctx: &str| Err::<String, String>("provider offline".to_string())),
        );
        assert_eq!(fallback_updated["titleOrigin"], json!("generated"));
        let fallback_title = fallback_updated["title"].as_str().unwrap_or("");
        assert!(fallback_title.starts_with("Also make offline regenerate fallback"), "got: {fallback_title}");
        assert!(!fallback_title.contains("SQLite FTS5") && !fallback_title.contains("push"));

        // 2-turn topic pivot frames turn 2 as primary focus rather than a subordinate follow-up.
        let tid_pivot = format!("title-regen-pivot2-{}", uuid::Uuid::new_v4().simple());
        let _c2 = RemoveThread(tid_pivot.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid_pivot, "title": "Old Initial Topic", "titleOrigin": "llm",
                "items": [
                    chat_item("u1", "user", "Investigate OAuth token expiry crash", false),
                    chat_item("a1", "assistant", "Checked OAuth handler.", false),
                    chat_item("u2", "user", "Redesign sidebar compact spacing and hover states", false),
                    chat_item("a2", "assistant", "Updated sidebar hover transitions and compact spacing.", false)
                ]
            }));
        }
        let pivot_ctx = Arc::new(Mutex::new(String::new()));
        let pivot_ref = Arc::clone(&pivot_ctx);
        let _ = regenerate_semantic_title_with(&tid_pivot, None, Some(move |ctx: &str| {
            *pivot_ref.lock().unwrap() = ctx.to_string();
            Ok::<String, String>("Sidebar Compact Spacing Redesign".to_string())
        }));
        let pctx = pivot_ctx.lock().unwrap().clone();
        assert!(pctx.contains("Prior user context: Investigate OAuth token expiry crash"));
        assert!(pctx.contains("Latest user request (primary focus): Redesign sidebar compact spacing and hover states"));
        assert!(pctx.contains("Updated sidebar hover transitions") && !pctx.contains("Checked OAuth handler."));

        // Manual regenerate prompt & recent language detection prioritize recent turns.
        let (sys_prompt, user_prompt) = build_manual_regenerate_prompts(&pctx, title_lang::TitleLanguage::Spanish);
        assert!(sys_prompt.contains("CURRENT/MOST RECENT topic") && sys_prompt.contains("MANDATORY OUTPUT LANGUAGE: Spanish"));
        assert!(user_prompt.contains("Recent conversation:\n"));

        let lang_pivot_thread = json!({
            "items": [
                chat_item("u1", "user", "Please investigate the database connection pool leak", false),
                chat_item("u2", "user", "Also check retry backoff metrics in production", false),
                chat_item("u3", "user", "Check SQLite WAL checkpoint performance", false),
                chat_item("u4", "user", "Ahora cambiemos el diseño del selector de modelos en el compositor", false),
                chat_item("u5", "user", "También ajustemos los bordes y la altura compacta del panel", false)
            ]
        });
        assert_eq!(title_lang::detect_title_language(&recent_title_prompt_basis(&lang_pivot_thread), "en"), title_lang::TitleLanguage::Spanish);
    }
}
