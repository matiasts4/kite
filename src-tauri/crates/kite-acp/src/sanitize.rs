//! Sanitizes leaked `<SYSTEM_MESSAGE>` protocol envelopes from chat text
//! while preserving genuine inline mentions and repairing paragraph seams.

pub const SYSTEM_MESSAGE_CASE1_HEADER: &str =
    "The following is a <SYSTEM_MESSAGE> not actually sent by the user";
pub const SYSTEM_MESSAGE_OPEN_TAG: &str = "<SYSTEM_MESSAGE>";
pub const SYSTEM_MESSAGE_CLOSE_TAG: &str = "</SYSTEM_MESSAGE>";

pub fn starts_with_system_message_envelope_header(text: &str) -> bool {
    let trimmed = text.trim_start_matches([' ', '\t', '\r', '\n']);
    if trimmed.starts_with(SYSTEM_MESSAGE_CASE1_HEADER) {
        return true;
    }
    if let Some(after_open) = trimmed.strip_prefix(SYSTEM_MESSAGE_OPEN_TAG) {
        return has_newline_then_message_tag(after_open);
    }
    false
}

fn has_newline_then_message_tag(after_open: &str) -> bool {
    let mut rest = after_open.trim_start_matches([' ', '\t']);
    let Some(next) = rest
        .strip_prefix("\r\n")
        .or_else(|| rest.strip_prefix('\n'))
    else {
        return false;
    };
    rest = next;
    loop {
        let trimmed_h = rest.trim_start_matches([' ', '\t']);
        if let Some(after_nl) = trimmed_h
            .strip_prefix("\r\n")
            .or_else(|| trimmed_h.strip_prefix('\n'))
        {
            rest = after_nl;
            continue;
        }
        return trimmed_h.starts_with("[Message]");
    }
}

fn find_system_message_envelope(s: &str, from: usize) -> Option<(usize, usize, bool)> {
    let mut pos1 = from;
    let case1 = loop {
        let Some(rel) = s[pos1..].find(SYSTEM_MESSAGE_CASE1_HEADER) else {
            break None;
        };
        let idx = pos1 + rel;
        if idx > 0 && s.as_bytes()[idx - 1] == b'`' {
            pos1 = idx + SYSTEM_MESSAGE_CASE1_HEADER.len();
            continue;
        }
        break Some((idx, idx + SYSTEM_MESSAGE_CASE1_HEADER.len()));
    };

    let mut pos2 = from;
    let case2 = loop {
        let Some(rel) = s[pos2..].find(SYSTEM_MESSAGE_OPEN_TAG) else {
            break None;
        };
        let idx = pos2 + rel;
        if idx > 0 && s.as_bytes()[idx - 1] == b'`' {
            pos2 = idx + SYSTEM_MESSAGE_OPEN_TAG.len();
            continue;
        }
        let after_open_idx = idx + SYSTEM_MESSAGE_OPEN_TAG.len();
        if has_newline_then_message_tag(&s[after_open_idx..]) {
            break Some((idx, after_open_idx));
        }
        pos2 = after_open_idx;
    };

    let (header_start, after_header) = match (case1, case2) {
        (Some(a), Some(b)) => {
            if a.0 <= b.0 {
                a
            } else {
                b
            }
        }
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => return None,
    };

    let mut block_start = header_start;
    if let Some(before_nl) = s[..header_start].strip_suffix('\n') {
        let before_line = before_nl.strip_suffix('\r').unwrap_or(before_nl);
        let line_start = before_line.rfind('\n').map_or(0, |p| p + 1);
        if before_line[line_start..].trim() == "user" {
            block_start = line_start;
        }
    }

    if let Some(rel_close) = s[after_header..].find(SYSTEM_MESSAGE_CLOSE_TAG) {
        Some((
            block_start,
            after_header + rel_close + SYSTEM_MESSAGE_CLOSE_TAG.len(),
            false,
        ))
    } else {
        Some((block_start, s.len(), true))
    }
}

pub struct SanitizedChatText {
    pub text: String,
    pub in_system_message: bool,
    pub stripped_leading: bool,
}

/// Sanitizes chat text, stripping leaked `<SYSTEM_MESSAGE>` protocol envelopes while preserving
/// genuine inline mentions and repairing paragraph seams.
pub fn sanitize_chat_text_with_state(
    text: &str,
    starts_in_system_message: bool,
) -> SanitizedChatText {
    let owned_filtered;
    let s: &str = if text
        .chars()
        .all(|ch| ch == '\n' || ch == '\r' || ch == '\t' || (ch as u32) >= 32)
    {
        text
    } else {
        owned_filtered = text
            .chars()
            .filter(|ch| *ch == '\n' || *ch == '\r' || *ch == '\t' || (*ch as u32) >= 32)
            .collect::<String>();
        &owned_filtered
    };

    let mut cursor = 0usize;
    let mut out = String::new();
    let mut stripped_any = false;
    let mut stripped_leading = starts_in_system_message;
    let mut pending_seam = false;
    let mut in_sys = false;

    if starts_in_system_message {
        stripped_any = true;
        if let Some(rel_close) = s.find(SYSTEM_MESSAGE_CLOSE_TAG) {
            cursor = rel_close + SYSTEM_MESSAGE_CLOSE_TAG.len();
            pending_seam = true;
        } else {
            return SanitizedChatText {
                text: String::new(),
                in_system_message: true,
                stripped_leading: true,
            };
        }
    }

    while cursor < s.len() {
        let Some((block_start, block_end, is_unclosed)) = find_system_message_envelope(s, cursor)
        else {
            break;
        };
        let before = &s[cursor..block_start];
        if before.trim().is_empty() {
            if !stripped_any {
                stripped_leading = true;
                pending_seam = true;
            }
        } else {
            if pending_seam {
                let trimmed_len = out.trim_end().len();
                out.truncate(trimmed_len);
                if !out.is_empty() {
                    out.push_str("\n\n");
                }
                out.push_str(before.trim_start());
            } else {
                out.push_str(before);
            }
            pending_seam = true;
        }
        stripped_any = true;
        in_sys = is_unclosed;
        cursor = block_end;
    }

    if !stripped_any {
        let bounded = if s.chars().count() <= 200_000 {
            s.to_string()
        } else {
            s.chars().take(200_000).collect()
        };
        return SanitizedChatText {
            text: bounded,
            in_system_message: false,
            stripped_leading: false,
        };
    }

    let tail = &s[cursor..];
    if tail.trim().is_empty() {
        let trimmed_len = out.trim_end().len();
        out.truncate(trimmed_len);
    } else if pending_seam {
        let trimmed_len = out.trim_end().len();
        out.truncate(trimmed_len);
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(tail.trim_start());
    } else {
        out.push_str(tail);
    }

    if out.chars().count() > 200_000 {
        out = out.chars().take(200_000).collect();
    }
    SanitizedChatText {
        text: out,
        in_system_message: in_sys,
        stripped_leading,
    }
}

pub fn sanitize_chat_text(text: &str) -> String {
    sanitize_chat_text_with_state(text, false).text
}
