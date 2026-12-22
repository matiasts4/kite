use super::types::{
    dedupe_preserving_order, normalize_reply_mode, AgentGroupRoom, MAX_GROUP_TURN_DEPTH,
};
use crate::persist::AgentProfile;
use std::collections::HashSet;

pub(crate) fn slugify_agent_name(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    slug
}

pub(crate) fn is_mention_boundary_char(ch: char) -> bool {
    !ch.is_ascii_alphanumeric() && ch != '_' && ch != '-'
}

fn is_file_path_token(token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    if token.contains('/') || token.contains('\\') || token.starts_with('.') {
        return true;
    }
    if let Some((stem, ext)) = token.rsplit_once('.') {
        if !stem.is_empty()
            && !ext.is_empty()
            && ext.len() <= 10
            && ext.chars().all(|c| c.is_ascii_alphanumeric())
        {
            return true;
        }
    }
    false
}

fn mask_range(bytes: &mut [u8], start: usize, end: usize) {
    let bound = end.min(bytes.len());
    for byte in &mut bytes[start..bound] {
        if *byte != b'\n' {
            *byte = b' ';
        }
    }
}

fn parse_fence_open(line: &str) -> Option<(u8, usize)> {
    let trimmed = line.trim_start_matches([' ', '\t']);
    let first = *trimmed.as_bytes().first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = trimmed.bytes().take_while(|&b| b == first).count();
    if count >= 3 {
        Some((first, count))
    } else {
        None
    }
}

fn is_fence_close(line: &str, fence_char: u8, fence_len: usize) -> bool {
    let trimmed = line.trim_start_matches([' ', '\t']);
    let count = trimmed.bytes().take_while(|&b| b == fence_char).count();
    count >= fence_len && trimmed[count..].trim().is_empty()
}

fn is_blockquote_line(line: &str) -> bool {
    let trimmed = line.trim_start_matches([' ', '\t']);
    trimmed.starts_with('>')
}

fn find_closing_quote(bytes: &[u8], open_idx: usize) -> Option<usize> {
    let mut i = open_idx + 1;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i += 2;
            continue;
        }
        if bytes[i] == b'"' {
            return Some(i);
        }
        if bytes[i] == b'\n' {
            return None;
        }
        i += 1;
    }
    None
}

fn find_closing_backtick_run(bytes: &[u8], start: usize, run_len: usize) -> Option<usize> {
    let mut i = start;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            // Stop at blank line to avoid runaway inline code spans across paragraphs.
            let mut next = i + 1;
            while next < bytes.len() && (bytes[next] == b' ' || bytes[next] == b'\t') {
                next += 1;
            }
            if next < bytes.len() && bytes[next] == b'\n' {
                return None;
            }
            i += 1;
            continue;
        }
        if bytes[i] == b'`' {
            let count = bytes[i..].iter().take_while(|&&b| b == b'`').count();
            if count == run_len {
                return Some(i + count);
            }
            i += count;
            continue;
        }
        i += 1;
    }
    None
}

/// Blanks out non-mention Markdown/text constructs while preserving exact byte offsets
/// and newlines: fenced code blocks, blockquotes, inline code spans, and double-quoted
/// strings containing `@` (while keeping `@"Multi Word"` agent mentions intact).
pub(crate) fn mask_non_mention_spans(body: &str) -> String {
    let mut bytes = body.as_bytes().to_vec();
    let len = bytes.len();

    // Pass 1: fenced code blocks and Markdown blockquotes (line-oriented).
    let mut active_fence: Option<(u8, usize)> = None;
    let mut line_start = 0usize;
    while line_start < len {
        let line_end = bytes[line_start..]
            .iter()
            .position(|&b| b == b'\n')
            .map(|rel| line_start + rel)
            .unwrap_or(len);
        let line = std::str::from_utf8(&bytes[line_start..line_end]).unwrap_or("");

        if let Some((fence_char, fence_len)) = active_fence {
            let closes = is_fence_close(line, fence_char, fence_len);
            mask_range(&mut bytes, line_start, line_end);
            if closes {
                active_fence = None;
            }
        } else if let Some(fence) = parse_fence_open(line) {
            active_fence = Some(fence);
            mask_range(&mut bytes, line_start, line_end);
        } else if is_blockquote_line(line) {
            mask_range(&mut bytes, line_start, line_end);
        }

        line_start = if line_end < len { line_end + 1 } else { len };
    }

    // Pass 2: inline code spans and double-quoted strings (preserving `@"Multi Word"`).
    let mut i = 0usize;
    while i < len {
        if bytes[i] == b'`' {
            let run_len = bytes[i..].iter().take_while(|&&b| b == b'`').count();
            if let Some(close_end) = find_closing_backtick_run(&bytes, i + run_len, run_len) {
                mask_range(&mut bytes, i, close_end);
                i = close_end;
                continue;
            }
            i += run_len;
            continue;
        }

        if bytes[i] == b'"' {
            let escaped = i > 0 && bytes[i - 1] == b'\\';
            if !escaped {
                let is_quoted_mention = if i > 0 && bytes[i - 1] == b'@' {
                    if i == 1 {
                        true
                    } else {
                        std::str::from_utf8(&bytes[..i - 1])
                            .ok()
                            .and_then(|prefix| prefix.chars().next_back())
                            .map(is_mention_boundary_char)
                            .unwrap_or(true)
                    }
                } else {
                    false
                };

                if let Some(close_idx) = find_closing_quote(&bytes, i) {
                    if !is_quoted_mention {
                        mask_range(&mut bytes, i, close_idx + 1);
                    }
                    i = close_idx + 1;
                    continue;
                }
            }
        }

        i += 1;
    }

    String::from_utf8(bytes).unwrap_or_else(|_| body.to_string())
}

fn trim_trailing_punctuation(token: &str) -> &str {
    token.trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']'])
}

/// Deterministically resolves `@mention` targets and routed agent IDs for a group turn.
///
/// Ignores fenced code blocks, inline code spans, blockquotes, double-quoted strings,
/// email-like tokens, and `@path/to/file` references. Matches `@AgentName`, quoted
/// `@"Multi Word"`, slug `@ship-guard`, and `@everyone` case-insensitively strictly
/// against `room.member_agent_ids`. Halts automatic routing when `turn_depth >= 3`.
pub fn resolve_group_turn_targets(
    room: &AgentGroupRoom,
    all_agents: &[AgentProfile],
    body: &str,
    sender_kind: &str,
    sender_id: &str,
    turn_depth: u32,
) -> (Vec<String>, Vec<String>) {
    let member_ids = dedupe_preserving_order(room.member_agent_ids.clone());
    struct MemberCandidate {
        id: String,
        name_lower: String,
        slug: String,
    }

    let mut candidates: Vec<MemberCandidate> = member_ids
        .iter()
        .filter_map(|member_id| {
            let profile = all_agents.iter().find(|a| &a.id == member_id)?;
            let name_lower = profile.name.trim().to_ascii_lowercase();
            let slug = slugify_agent_name(&profile.name);
            Some(MemberCandidate {
                id: profile.id.clone(),
                name_lower,
                slug,
            })
        })
        .collect();

    // Match longest full names first when scanning unquoted `@Multi Word` mentions.
    let mut name_order: Vec<usize> = (0..candidates.len()).collect();
    name_order.sort_by(|&a, &b| candidates[b].name_lower.len().cmp(&candidates[a].name_lower.len()));

    let sanitized = mask_non_mention_spans(body);
    let mut mentioned_agent_ids: Vec<String> = Vec::new();
    let mut mentioned_seen: HashSet<String> = HashSet::new();

    let mut idx = 0usize;
    while idx < sanitized.len() {
        let ch = match sanitized[idx..].chars().next() {
            Some(c) => c,
            None => break,
        };
        if ch != '@' {
            idx += ch.len_utf8();
            continue;
        }

        let prev_ok = if idx == 0 {
            true
        } else {
            sanitized[..idx]
                .chars()
                .next_back()
                .map(is_mention_boundary_char)
                .unwrap_or(true)
        };
        if !prev_ok {
            idx += 1;
            continue;
        }

        let after_at = &sanitized[idx + 1..];
        if after_at.starts_with('"') {
            if let Some(rel_end) = after_at[1..].find('"') {
                let raw_quoted = after_at[1..1 + rel_end].trim();
                let quoted_lower = raw_quoted.to_ascii_lowercase();
                let quoted_slug = slugify_agent_name(raw_quoted);
                if let Some(found) = candidates.iter().find(|c| {
                    (!c.name_lower.is_empty() && c.name_lower == quoted_lower)
                        || (!c.slug.is_empty() && c.slug == quoted_slug)
                        || c.id.eq_ignore_ascii_case(raw_quoted)
                }) {
                    if mentioned_seen.insert(found.id.clone()) {
                        mentioned_agent_ids.push(found.id.clone());
                    }
                }
                idx += 1 + 1 + rel_end + 1;
                continue;
            }
        }

        // Capture extended token including path separators and dots to filter file path refs.
        let ext_token_len = after_at
            .char_indices()
            .take_while(|(_, c)| {
                c.is_ascii_alphanumeric()
                    || *c == '_'
                    || *c == '-'
                    || *c == '.'
                    || *c == '/'
                    || *c == '\\'
            })
            .last()
            .map(|(offset, c)| offset + c.len_utf8())
            .unwrap_or(0);

        if ext_token_len > 0 {
            let trimmed_token = trim_trailing_punctuation(&after_at[..ext_token_len]);
            if is_file_path_token(trimmed_token) {
                idx += 1 + ext_token_len;
                continue;
            }
        }

        let after_lower = after_at.to_ascii_lowercase();
        let mut matched_full_name = false;
        for &c_idx in &name_order {
            let candidate = &candidates[c_idx];
            if candidate.name_lower.is_empty() || !after_lower.starts_with(&candidate.name_lower) {
                continue;
            }
            let boundary_ok = after_at[candidate.name_lower.len()..]
                .chars()
                .next()
                .map(is_mention_boundary_char)
                .unwrap_or(true);
            if boundary_ok {
                if mentioned_seen.insert(candidate.id.clone()) {
                    mentioned_agent_ids.push(candidate.id.clone());
                }
                idx += 1 + candidate.name_lower.len();
                matched_full_name = true;
                break;
            }
        }
        if matched_full_name {
            continue;
        }

        let token_len = after_at
            .char_indices()
            .take_while(|(_, c)| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .last()
            .map(|(offset, c)| offset + c.len_utf8())
            .unwrap_or(0);
        if token_len > 0 {
            let token = &after_at[..token_len];
            let token_lower = token.to_ascii_lowercase();
            if token_lower == "everyone" {
                for id in &member_ids {
                    if sender_kind == "agent" && id == sender_id {
                        continue;
                    }
                    if mentioned_seen.insert(id.clone()) {
                        mentioned_agent_ids.push(id.clone());
                    }
                }
                idx += 1 + token_len;
                continue;
            }

            let token_slug = slugify_agent_name(token);
            if let Some(found) = candidates.iter().find(|c| {
                (!c.slug.is_empty() && c.slug == token_slug)
                    || (!c.name_lower.is_empty() && c.name_lower == token_lower)
                    || c.id.eq_ignore_ascii_case(token)
            }) {
                if mentioned_seen.insert(found.id.clone()) {
                    mentioned_agent_ids.push(found.id.clone());
                }
            }
            idx += 1 + token_len;
        } else {
            idx += 1;
        }
    }

    candidates.clear();

    if turn_depth >= MAX_GROUP_TURN_DEPTH {
        return (mentioned_agent_ids, Vec::new());
    }

    let reply_mode = normalize_reply_mode(Some(&room.reply_mode))
        .unwrap_or_else(|| "mentions".to_string());

    let mut routed = if !mentioned_agent_ids.is_empty() {
        mentioned_agent_ids.clone()
    } else if sender_kind == "builder" {
        match reply_mode.as_str() {
            "all" => member_ids,
            "lead" => member_ids.into_iter().take(1).collect(),
            _ => Vec::new(),
        }
    } else {
        Vec::new()
    };

    if sender_kind == "agent" {
        routed.retain(|id| id != sender_id);
    }

    (mentioned_agent_ids, routed)
}
