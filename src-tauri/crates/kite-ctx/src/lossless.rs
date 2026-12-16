use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;

use crate::pipeline::{CompressionStrategy, ContentKind};

const FOLD_MIN_BLOCK: usize = 3;
const FOLD_MAX_BLOCK: usize = 64;
const FOLD_MAX_CANDIDATES: usize = 8;
const FOLD_MAX_LINES: usize = 20_000;
const MAX_ESCAPE_STRING_SCAN_BYTES: usize = 4_096;

fn data_uri_base64_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"data:[a-zA-Z0-9.+/-]+;base64,[A-Za-z0-9+/=]{256,}").unwrap())
}

fn raw_base64_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[A-Za-z0-9+/]{512,}={0,2}").unwrap())
}

fn svg_block_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<svg\b[^>]*>.*?</svg>").unwrap())
}

fn style_block_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<style\b[^>]*>.*?</style>").unwrap())
}

fn inline_style_attr_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?is)\sstyle\s*=\s*(?:"[^"]{64,}"|'[^']{64,}')"#).unwrap())
}

fn svg_path_data_attr_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?is)\sd\s*=\s*(?:"[^"]{64,}"|'[^']{64,}')"#).unwrap())
}

fn run_marker_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\.\.\. \(repeated (\d+) times\)$").unwrap())
}

fn block_marker_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\.\.\. \(repeats (\d+) lines from (\d+) lines back\)$").unwrap())
}

fn timestamp_row_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^\s*\[?(?:\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}|\d{2}/\d{2}/\d{2,4}[ T]\d{1,2}:\d{2}|[A-Z][a-z]{2}\s+\d{1,2}\s+\d{1,2}:\d{2}|\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?(?:\s|\]|$))",
        )
        .unwrap()
    })
}

fn grep_row_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?P<path>[^\n:]+|[A-Za-z]:[^\n:]+):(?P<line>\d+):(?P<content>.*)$").unwrap())
}

fn heading_row_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?P<line>\d+):(?P<content>.*)$").unwrap())
}

fn dir_data_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?P<base>[^/\n:]+):(?P<line>\d+):(?P<content>.*)$").unwrap())
}

fn diff_index_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^index [0-9a-fA-F]+\.\.[0-9a-fA-F]+(?: [0-7]+)?$").unwrap())
}

fn path_row_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^(?P<dir>(?:[A-Za-z]:/(?:[^/\s:]+/)*|(?:\.{0,2}/)?(?:[^/\s:]+/)+))(?P<base>[^/\s:]+)$",
        )
        .unwrap()
    })
}

fn split_keep_trailing(text: &str) -> (Vec<&str>, bool) {
    if text.is_empty() {
        return (Vec::new(), false);
    }
    let had_trailing = text.ends_with('\n');
    let body = if had_trailing {
        &text[..text.len() - 1]
    } else {
        text
    };
    (body.split('\n').collect(), had_trailing)
}

fn join_keep_trailing(lines: &[String], had_trailing: bool) -> String {
    let mut out = lines.join("\n");
    if had_trailing {
        out.push('\n');
    }
    out
}

fn is_line_erase_csi(seq: &str) -> bool {
    matches!(seq, "\x1b[K" | "\x1b[0K" | "\x1b[1K" | "\x1b[2K")
}

/// Zero-copy fast-path ANSI escape stripper returning `Cow::Borrowed` when no `ESC` (`0x1b`)
/// byte is present, and boundedly stripping CSI, OSC, DCS, APC, PM, SOS, and ISO-2022 sequences.
pub fn strip_ansi_cow(input: &str) -> Cow<'_, str> {
    strip_ansi_cow_impl(input, false)
}

fn strip_ansi_cow_impl(input: &str, preserve_line_erase: bool) -> Cow<'_, str> {
    let bytes = input.as_bytes();
    let Some(first_esc) = memchr::memchr(0x1b, bytes) else {
        return Cow::Borrowed(input);
    };

    let mut out = String::with_capacity(input.len());
    let mut last_copied = 0usize;
    let mut i = first_esc;

    loop {
        if i > last_copied {
            out.push_str(&input[last_copied..i]);
        }
        if i >= bytes.len() {
            break;
        }

        // `bytes[i] == 0x1b`
        if i + 1 >= bytes.len() {
            // Trailing lone ESC at EOF.
            break;
        }

        let next = bytes[i + 1];
        let mut emitted_len = 0usize;
        let advance_to = match next {
            // CSI: ESC [ params/intermediates final
            b'[' => {
                let limit = (i + 256).min(bytes.len());
                let mut j = i + 2;
                while j < limit && (0x20..=0x3f).contains(&bytes[j]) {
                    j += 1;
                }
                if j < limit && (0x40..=0x7e).contains(&bytes[j]) {
                    let end = j + 1;
                    if preserve_line_erase && is_line_erase_csi(&input[i..end]) {
                        emitted_len = end - i;
                    }
                    end
                } else {
                    i + 2
                }
            }
            // OSC: ESC ] ... (BEL or ST)
            b']' => {
                let limit = (i + MAX_ESCAPE_STRING_SCAN_BYTES).min(bytes.len());
                let mut j = i + 2;
                let mut end = i + 2;
                while j < limit {
                    if bytes[j] == 0x07 {
                        end = j + 1;
                        break;
                    }
                    if bytes[j] == 0x1b && j + 1 < bytes.len() && bytes[j + 1] == b'\\' {
                        end = j + 2;
                        break;
                    }
                    if bytes[j] == b'\n' {
                        break;
                    }
                    j += 1;
                }
                end
            }
            // DCS (P), SOS (X), PM (^), APC (_): ESC <ch> ... ST (ESC \)
            b'P' | b'X' | b'^' | b'_' => {
                let limit = (i + MAX_ESCAPE_STRING_SCAN_BYTES).min(bytes.len());
                let mut j = i + 2;
                let mut end = i + 2;
                while j < limit {
                    if bytes[j] == 0x1b && j + 1 < bytes.len() && bytes[j + 1] == b'\\' {
                        end = j + 2;
                        break;
                    }
                    j += 1;
                }
                end
            }
            // ISO-2022 / nF escape sequences: ESC <0x20..=0x2f>+ <0x30..=0x7e>
            0x20..=0x2f => {
                let limit = (i + 16).min(bytes.len());
                let mut j = i + 1;
                while j < limit && (0x20..=0x2f).contains(&bytes[j]) {
                    j += 1;
                }
                if j < limit && (0x30..=0x7e).contains(&bytes[j]) {
                    j + 1
                } else {
                    i + 2
                }
            }
            // Standard 2-byte Fp/Fe/Fs ESC sequences (ESC =, ESC >, ESC M, ESC 7, ESC 8, ESC c, etc.)
            0x30..=0x7e => i + 2,
            _ => i + 1,
        };

        if emitted_len > 0 {
            out.push_str(&input[i..i + emitted_len]);
        }
        last_copied = advance_to;
        match memchr::memchr(0x1b, &bytes[advance_to..]) {
            Some(rel) => i = advance_to + rel,
            None => {
                out.push_str(&input[advance_to..]);
                break;
            }
        }
    }

    Cow::Owned(out)
}

/// Remove non-semantic ANSI CSI/OSC/DCS/ISO-2022 escape sequences and collapse `\r`-overwritten
/// terminal progress bars together with line-erase CSI sequences (`\x1b[2K`, `\x1b[K`,
/// `\x1b[0K`, `\x1b[1K`) while preserving CRLF line endings cleanly.
pub fn strip_ansi(text: &str) -> String {
    if !text.as_bytes().contains(&0x1b) {
        return if text.as_bytes().contains(&b'\r') {
            strip_carriage_return_progress(text)
        } else {
            text.to_string()
        };
    }
    let no_other_ansi = strip_ansi_cow_impl(text, true);
    if !no_other_ansi.contains("\x1b[") {
        return strip_carriage_return_progress(&no_other_ansi);
    }
    resolve_line_erase_and_cr(&no_other_ansi)
}

fn resolve_line_erase_and_cr(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    let mut out = Vec::with_capacity(lines.len());
    for line in lines {
        if !line.contains("\x1b[") {
            let stripped_crlf = line.strip_suffix('\r').unwrap_or(line);
            if stripped_crlf.contains('\r') {
                let final_frame = stripped_crlf
                    .rsplit('\r')
                    .find(|seg| !seg.is_empty())
                    .unwrap_or("");
                out.push(final_frame.to_string());
            } else {
                out.push(line.to_string());
            }
            continue;
        }
        if let Some(resolved) = apply_line_erase_buffer(line) {
            out.push(resolved);
        }
    }
    if out.is_empty() {
        return String::new();
    }
    join_keep_trailing(&out, had_trailing)
}

fn apply_line_erase_buffer(line: &str) -> Option<String> {
    let mut buf: Vec<char> = Vec::new();
    let mut cursor = 0usize;
    let mut had_erase = false;
    let bytes = line.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            let rest = &line[i..];
            if rest.starts_with("\x1b[2K") {
                buf.clear();
                cursor = 0;
                had_erase = true;
                i += 4;
                continue;
            } else if rest.starts_with("\x1b[0K") {
                buf.truncate(cursor);
                had_erase = true;
                i += 4;
                continue;
            } else if rest.starts_with("\x1b[1K") {
                buf.drain(..cursor.min(buf.len()));
                cursor = 0;
                had_erase = true;
                i += 4;
                continue;
            } else if rest.starts_with("\x1b[K") {
                buf.truncate(cursor);
                had_erase = true;
                i += 3;
                continue;
            }
        }
        let ch = line[i..].chars().next()?;
        i += ch.len_utf8();
        if ch == '\r' {
            cursor = 0;
        } else {
            if cursor < buf.len() {
                buf[cursor] = ch;
            } else {
                buf.push(ch);
            }
            cursor += 1;
        }
    }

    if had_erase && buf.is_empty() {
        None
    } else {
        Some(buf.into_iter().collect())
    }
}

/// Resolve `\r`-overwritten terminal progress lines (keeping the final frame per line)
/// while leaving standard `\r\n` newlines untouched.
pub fn strip_carriage_return_progress(text: &str) -> String {
    if !text.contains('\r') {
        return text.to_string();
    }
    let (lines, had_trailing) = split_keep_trailing(text);
    let mut out = Vec::with_capacity(lines.len());
    for line in lines {
        let stripped_crlf = line.strip_suffix('\r').unwrap_or(line);
        if stripped_crlf.contains('\r') {
            let final_frame = stripped_crlf
                .rsplit('\r')
                .find(|seg| !seg.is_empty())
                .unwrap_or("");
            out.push(final_frame.to_string());
        } else {
            out.push(line.to_string());
        }
    }
    join_keep_trailing(&out, had_trailing)
}

/// Replace large inline base64 data URIs (`>= 256` chars) and standalone base64 payloads
/// (`>= 512` chars with mixed alphanumeric characters) with a compact char-count marker.
pub fn elide_base64_blobs(text: &str) -> String {
    let step1 = data_uri_base64_re().replace_all(text, |caps: &regex::Captures| {
        let len = caps[0].len();
        format!("[data-uri base64 elided: {len} chars]")
    });
    if step1.len() < 512 {
        return step1.into_owned();
    }
    raw_base64_re()
        .replace_all(&step1, |caps: &regex::Captures| {
            let m = &caps[0];
            let has_upper = m.bytes().any(|b| b.is_ascii_uppercase());
            let has_lower = m.bytes().any(|b| b.is_ascii_lowercase());
            let has_digit = m.bytes().any(|b| b.is_ascii_digit());
            if has_upper && has_lower && has_digit {
                format!("[base64 elided: {} chars]", m.len())
            } else {
                m.to_string()
            }
        })
        .into_owned()
}

/// Strip noisy `<svg>...</svg>`, `<style>...</style>`, and verbose inline `style="..."` /
/// SVG `d="..."` attributes from DOM/browser captures while preserving structure.
pub fn elide_svg_and_style_noise(input: &str) -> String {
    if input.is_empty() {
        return String::new();
    }
    let step1 = svg_block_re().replace_all(input, |caps: &regex::Captures| {
        let len = caps[0].len();
        if len > 48 {
            format!("<svg [elided: {len} chars]/>")
        } else {
            caps[0].to_string()
        }
    });
    let step2 = style_block_re().replace_all(&step1, |caps: &regex::Captures| {
        let len = caps[0].len();
        if len > 48 {
            format!("<style [elided: {len} chars]/>")
        } else {
            caps[0].to_string()
        }
    });
    let step3 = inline_style_attr_re().replace_all(&step2, |caps: &regex::Captures| {
        format!(" style=\"[elided: {} chars]\"", caps[0].len())
    });
    let step4 = svg_path_data_attr_re().replace_all(&step3, |caps: &regex::Captures| {
        format!(" d=\"[elided: {} chars]\"", caps[0].len())
    });
    elide_base64_blobs(&step4)
}

/// Collapse runs of >=2 identical consecutive lines into `<line>\n... (repeated N times)`.
pub fn collapse_runs(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        let mut j = i;
        while j + 1 < lines.len() && lines[j + 1] == lines[i] {
            j += 1;
        }
        let run_len = j - i + 1;
        out.push(lines[i].to_string());
        if run_len >= 2 {
            out.push(format!("... (repeated {run_len} times)"));
        }
        i = j + 1;
    }
    join_keep_trailing(&out, had_trailing)
}

/// Exact inverse of [`collapse_runs`].
pub fn expand_runs(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        if i + 1 < lines.len() {
            if let Some(caps) = run_marker_re().captures(lines[i + 1]) {
                if let Ok(count) = caps[1].parse::<usize>() {
                    for _ in 0..count {
                        out.push(lines[i].to_string());
                    }
                    i += 2;
                    continue;
                }
            }
        }
        out.push(lines[i].to_string());
        i += 1;
    }
    join_keep_trailing(&out, had_trailing)
}

/// Collapse repeated multi-line blocks (`>= 3` lines) into LZ-style back-references.
pub fn fold_repeated_blocks(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    let n = lines.len();
    if n < FOLD_MIN_BLOCK * 2 || n > FOLD_MAX_LINES {
        return text.to_string();
    }

    let mut positions: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut out: Vec<String> = Vec::with_capacity(n);
    let mut i = 0;

    while i < n {
        let mut best_len = 0usize;
        let mut best_dist = 0usize;

        if let Some(cands) = positions.get(lines[i]) {
            for &q in cands.iter().rev() {
                let max_len = FOLD_MAX_BLOCK.min(n - i).min(i - q);
                let mut length = 0usize;
                while length < max_len && lines[q + length] == lines[i + length] {
                    length += 1;
                }
                if length > best_len {
                    best_len = length;
                    best_dist = i - q;
                }
            }
        }

        if best_len >= FOLD_MIN_BLOCK {
            let marker = format!("... (repeats {best_len} lines from {best_dist} lines back)");
            let block_chars: usize = (0..best_len).map(|k| lines[i + k].len() + 1).sum();
            if block_chars > marker.len() + 1 {
                out.push(marker);
                for k in 0..best_len {
                    remember_pos(&mut positions, lines[i + k], i + k);
                }
                i += best_len;
                continue;
            }
        }

        remember_pos(&mut positions, lines[i], i);
        out.push(lines[i].to_string());
        i += 1;
    }

    join_keep_trailing(&out, had_trailing)
}

fn remember_pos<'a>(positions: &mut HashMap<&'a str, Vec<usize>>, line: &'a str, idx: usize) {
    let bucket = positions.entry(line).or_default();
    bucket.push(idx);
    if bucket.len() > FOLD_MAX_CANDIDATES {
        bucket.remove(0);
    }
}

/// Exact inverse of [`fold_repeated_blocks`].
pub fn unfold_repeated_blocks(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    for line in lines {
        if let Some(caps) = block_marker_re().captures(line) {
            if let (Ok(len), Ok(dist)) = (caps[1].parse::<usize>(), caps[2].parse::<usize>()) {
                if dist <= out.len() && len <= dist {
                    let start = out.len() - dist;
                    let slice: Vec<String> = out[start..start + len].to_vec();
                    out.extend(slice);
                    continue;
                }
            }
        }
        out.push(line.to_string());
    }
    join_keep_trailing(&out, had_trailing)
}

/// Group `path:line:content` search output under shared file headings.
pub fn search_heading(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut current_path: Option<String> = None;

    for line in lines {
        let matched = if timestamp_row_re().is_match(line) {
            None
        } else {
            grep_row_re().captures(line)
        };

        if let Some(caps) = matched {
            let path = &caps["path"];
            if current_path.as_deref() != Some(path) {
                out.push(path.to_string());
                current_path = Some(path.to_string());
            }
            out.push(format!("{}:{}", &caps["line"], &caps["content"]));
        } else {
            out.push(line.to_string());
            current_path = None;
        }
    }

    join_keep_trailing(&out, had_trailing)
}

/// Exact inverse of [`search_heading`].
pub fn search_unheading(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut current_path: Option<&str> = None;
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        let data = heading_row_re().captures(line);
        if let (Some(path), Some(caps)) = (current_path, data.as_ref()) {
            out.push(format!("{path}:{}:{}", &caps["line"], &caps["content"]));
            i += 1;
            continue;
        }
        if data.is_none() && i + 1 < lines.len() && heading_row_re().is_match(lines[i + 1]) {
            current_path = Some(line);
            i += 1;
            continue;
        }
        current_path = None;
        out.push(line.to_string());
        i += 1;
    }

    join_keep_trailing(&out, had_trailing)
}

/// Group `dir/file:line:content` search rows by shared parent directory header (`dir/`).
pub fn search_dir_heading(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut current_dir: Option<String> = None;

    for line in lines {
        let matched = if timestamp_row_re().is_match(line) {
            None
        } else {
            grep_row_re().captures(line)
        };

        if let Some(caps) = matched {
            let path = &caps["path"];
            if let Some(cut) = path.rfind(['/', '\\']) {
                let (dir_part, base) = (&path[..cut + 1], &path[cut + 1..]);
                if current_dir.as_deref() != Some(dir_part) {
                    out.push(dir_part.to_string());
                    current_dir = Some(dir_part.to_string());
                }
                out.push(format!("{base}:{}:{}", &caps["line"], &caps["content"]));
                continue;
            }
        }
        out.push(line.to_string());
        current_dir = None;
    }

    join_keep_trailing(&out, had_trailing)
}

/// Exact inverse of [`search_dir_heading`].
pub fn search_dir_unheading(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut current_dir: Option<&str> = None;
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        let is_data = dir_data_re().is_match(line);
        if let Some(dir) = current_dir {
            if is_data {
                out.push(format!("{dir}{line}"));
                i += 1;
                continue;
            }
        }
        if line.ends_with('/') && i + 1 < lines.len() && dir_data_re().is_match(lines[i + 1]) {
            current_dir = Some(line);
            i += 1;
            continue;
        }
        current_dir = None;
        out.push(line.to_string());
        i += 1;
    }

    join_keep_trailing(&out, had_trailing)
}

/// Group file-path listings (`find` / `rg --files`) by repeated directory headers (`dir/`).
pub fn path_heading(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    let parsed: Vec<Option<(usize, usize)>> = lines
        .iter()
        .map(|line| {
            let normalized = line.replace('\\', "/");
            path_row_re()
                .captures(&normalized)
                .and_then(|caps| Some((caps.name("dir")?.end(), caps.name("base")?.start())))
        })
        .collect();
    let path_count = parsed.iter().filter(|m| m.is_some()).count();
    if path_count < 2 {
        return text.to_string();
    }

    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut current: Option<String> = None;
    for (line, spans) in lines.iter().zip(parsed.into_iter()) {
        if let Some((dir_end, base_start)) = spans {
            let dir = &line[..dir_end];
            if current.as_deref() != Some(dir) {
                out.push(dir.to_string());
                current = Some(dir.to_string());
            }
            out.push(line[base_start..].to_string());
        } else {
            out.push((*line).to_string());
            current = None;
        }
    }
    join_keep_trailing(&out, had_trailing)
}

/// Exact inverse of [`path_heading`].
pub fn path_unheading(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut current: Option<&str> = None;
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        let is_base = !line.is_empty() && !line.contains('/') && !line.contains('\\');
        if let Some(dir) = current {
            if is_base {
                out.push(format!("{dir}{line}"));
                i += 1;
                continue;
            }
        }
        if (line.ends_with('/') || line.ends_with('\\'))
            && i + 1 < lines.len()
            && !lines[i + 1].is_empty()
            && !lines[i + 1].contains('/')
            && !lines[i + 1].contains('\\')
        {
            current = Some(line);
            i += 1;
            continue;
        }
        current = None;
        out.push(line.to_string());
        i += 1;
    }

    join_keep_trailing(&out, had_trailing)
}

/// Drop `index <sha>..<sha>[ mode]` bookkeeping lines from unified diffs.
pub fn diff_strip_index(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let out: Vec<String> = lines
        .into_iter()
        .filter(|line| !diff_index_re().is_match(line))
        .map(str::to_string)
        .collect();
    join_keep_trailing(&out, had_trailing)
}

/// Trim trailing whitespace per line and collapse multiple consecutive blank lines to one.
pub fn minify_blank_lines(text: &str) -> String {
    let (lines, had_trailing) = split_keep_trailing(text);
    if lines.is_empty() {
        return text.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut blank_run = 0usize;
    for line in lines {
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            blank_run += 1;
            if blank_run == 1 {
                out.push(String::new());
            }
        } else {
            blank_run = 0;
            out.push(trimmed.to_string());
        }
    }
    join_keep_trailing(&out, had_trailing)
}

fn lossless_enabled() -> bool {
    match std::env::var("KITE_CTX_LOSSLESS") {
        Ok(raw) => !matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "no" | "off"
        ),
        Err(_) => true,
    }
}

/// Dispatch deterministic Stage-0 lossless transforms with strict size & round-trip checks.
pub fn compact_lossless(content: &str, kind: ContentKind) -> String {
    if content.is_empty() || !lossless_enabled() {
        return content.to_string();
    }

    match kind {
        ContentKind::Log => {
            let baseline = elide_base64_blobs(&strip_ansi(content));
            let candidate = collapse_runs(&baseline);
            let best = if expand_runs(&candidate) == baseline && candidate.len() < baseline.len() {
                candidate
            } else {
                baseline
            };
            let minified = minify_blank_lines(&best);
            let final_out = if minified.len() < best.len() {
                minified
            } else {
                best
            };
            if final_out.len() < content.len() {
                final_out
            } else {
                content.to_string()
            }
        }
        ContentKind::Grep => {
            let mut best = content.to_string();
            let cand_file = search_heading(content);
            if search_unheading(&cand_file) == content && cand_file.len() < best.len() {
                best = cand_file;
            }
            let cand_dir = search_dir_heading(content);
            if search_dir_unheading(&cand_dir) == content && cand_dir.len() < best.len() {
                best = cand_dir;
            }
            best
        }
        ContentKind::Paths => {
            let candidate = path_heading(content);
            if path_unheading(&candidate) == content && candidate.len() < content.len() {
                candidate
            } else {
                content.to_string()
            }
        }
        ContentKind::Diff => {
            let candidate = diff_strip_index(content);
            if candidate.len() < content.len() {
                candidate
            } else {
                content.to_string()
            }
        }
        ContentKind::Json => match serde_json::from_str::<serde_json::Value>(content.trim()) {
            Ok(value) => {
                let compact = serde_json::to_string(&value).unwrap_or_else(|_| content.to_string());
                if compact.len() < content.len() {
                    compact
                } else {
                    content.to_string()
                }
            }
            Err(_) => content.to_string(),
        },
        ContentKind::Dom => {
            let cleaned = minify_blank_lines(&elide_svg_and_style_noise(&strip_ansi(content)));
            if cleaned.len() < content.len() {
                cleaned
            } else {
                content.to_string()
            }
        }
        ContentKind::AxTree | ContentKind::NetworkWaterfall => {
            let baseline = elide_base64_blobs(&strip_ansi(content));
            let runs_folded = collapse_runs(&baseline);
            let best = if expand_runs(&runs_folded) == baseline && runs_folded.len() < baseline.len()
            {
                runs_folded
            } else {
                baseline
            };
            let minified = minify_blank_lines(&best);
            if minified.len() < content.len() {
                minified
            } else {
                content.to_string()
            }
        }
        ContentKind::Text | ContentKind::Auto => {
            let baseline = elide_base64_blobs(&strip_ansi(content));
            let runs_folded = collapse_runs(&baseline);
            let candidate = if expand_runs(&runs_folded) == baseline {
                let blocks_folded = fold_repeated_blocks(&runs_folded);
                if unfold_repeated_blocks(&blocks_folded) == runs_folded {
                    blocks_folded
                } else {
                    runs_folded
                }
            } else {
                baseline
            };
            let minified = minify_blank_lines(&candidate);
            let best = if minified.len() < candidate.len() {
                minified
            } else {
                candidate
            };
            if best.len() < content.len() {
                best
            } else {
                content.to_string()
            }
        }
    }
}

/// Strategy wrapper over [`compact_lossless`].
pub struct LosslessStrategy {
    pub kind: ContentKind,
}

impl CompressionStrategy for LosslessStrategy {
    fn name(&self) -> &'static str {
        "lossless"
    }

    fn compress(&self, input: &str) -> String {
        compact_lossless(input, self.kind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_ansi_and_collapses_runs_reversibly() {
        let line = "\x1b[32m[2026-11-18] INFO worker heartbeat accepted\x1b[0m\n";
        let raw = line.repeat(5);
        let compressed = compact_lossless(&raw, ContentKind::Log);
        assert!(compressed.contains("... (repeated 5 times)"));
        assert!(!compressed.contains("\x1b["));
        assert_eq!(
            expand_runs(&compressed),
            "[2026-11-18] INFO worker heartbeat accepted\n".repeat(5)
        );
    }

    #[test]
    fn avoids_expanding_short_runs_when_marker_is_longer() {
        let raw = "ok\nok\nok\n";
        assert_eq!(compact_lossless(raw, ContentKind::Log), raw);
    }

    #[test]
    fn folds_repeated_multiline_blocks_reversibly() {
        let original = "\
name: alpha
image: rust:1.88
memory: 128Mi
cpu: 100m
name: beta
image: rust:1.88
memory: 128Mi
cpu: 100m
";
        let folded = fold_repeated_blocks(original);
        assert!(folded.contains("... (repeats 3 lines from 4 lines back)"));
        assert_eq!(unfold_repeated_blocks(&folded), original);
    }

    #[test]
    fn groups_grep_by_file_and_directory_reversibly() {
        let same_file = "\
src/lib.rs:10:pub mod lossless;
src/lib.rs:11:pub mod crusher;
src/lib.rs:12:pub mod ledger;
";
        let file_folded = compact_lossless(same_file, ContentKind::Grep);
        assert!(file_folded.starts_with("src/lib.rs\n10:pub mod lossless;"));
        assert_eq!(search_unheading(&file_folded), same_file);

        let same_dir = "\
src/components/telemetry/A.tsx:5:export const A = 1;
src/components/telemetry/B.tsx:8:export const B = 2;
src/components/telemetry/C.tsx:9:export const C = 3;
";
        let dir_folded = compact_lossless(same_dir, ContentKind::Grep);
        assert!(dir_folded.starts_with("src/components/telemetry/\nA.tsx:5:"));
        assert_eq!(search_dir_unheading(&dir_folded), same_dir);
    }

    #[test]
    fn skips_timestamp_lines_during_search_heading() {
        let log = "2026-11-18 14:30:00 [INFO] a\n2026-11-18 14:30:01 [INFO] b\n";
        assert_eq!(search_heading(log), log);
    }

    #[test]
    fn strips_diff_index_and_folds_paths() {
        let diff = "diff --git a/a.rs b/a.rs\nindex 1111111..2222222 100644\n--- a/a.rs\n+++ b/a.rs\n";
        let stripped = compact_lossless(diff, ContentKind::Diff);
        assert!(!stripped.contains("index 1111111..2222222"));

        let paths = "src/crates/ctx/a.rs\nsrc/crates/ctx/b.rs\nsrc/crates/ctx/c.rs\n";
        let folded_paths = compact_lossless(paths, ContentKind::Paths);
        assert!(folded_paths.starts_with("src/crates/ctx/\na.rs\n"));
        assert_eq!(path_unheading(&folded_paths), paths);
    }

    #[test]
    fn folds_windows_backslash_and_drive_paths_reversibly() {
        let drive_paths = "C:\\repo\\src\\main.rs\nC:\\repo\\src\\lib.rs\nC:\\repo\\src\\ctx_bridge.rs\n";
        let folded_drive = path_heading(drive_paths);
        assert!(folded_drive.starts_with("C:\\repo\\src\\\nmain.rs\nlib.rs\nctx_bridge.rs"));
        assert_eq!(path_unheading(&folded_drive), drive_paths);
        assert_eq!(compact_lossless(drive_paths, ContentKind::Paths), folded_drive);

        let rel_win_paths = "src\\lib\\operator\\index.ts\nsrc\\lib\\operator\\prompt.ts\nsrc\\lib\\operator\\contract.ts\n";
        let folded_rel = compact_lossless(rel_win_paths, ContentKind::Paths);
        assert!(folded_rel.starts_with("src\\lib\\operator\\\nindex.ts\n"));
        assert_eq!(path_unheading(&folded_rel), rel_win_paths);
    }

    #[test]
    fn returns_unchanged_when_transform_would_not_shrink() {
        let tiny = "short\n";
        assert_eq!(compact_lossless(tiny, ContentKind::Text), tiny);
    }

    #[test]
    fn collapses_carriage_return_progress_and_elides_base64_blobs() {
        let progress = "Downloading 10%\rDownloading 55%\rDownloading 100% done\n";
        assert_eq!(strip_ansi(progress), "Downloading 100% done\n");

        let b64 = "AbCdEf0123456789+/".repeat(40);
        let payload = format!("header\ndata:image/png;base64,{b64}\nfooter\n");
        let compacted = compact_lossless(&payload, ContentKind::Log);
        assert!(compacted.contains("base64 elided:"));
        assert!(compacted.contains("header"));
        assert!(compacted.contains("footer"));
        assert!(compacted.len() < 120);
    }

    #[test]
    fn elides_svg_and_style_noise_in_dom_captures() {
        let noisy_svg = format!("<svg viewBox=\"0 0 24 24\"><path d=\"{}\"/></svg>", "M10 10 L20 20 ".repeat(20));
        let noisy_style = format!("<style>{}</style>", ".cls { color: red; padding: 8px; }\n".repeat(12));
        let html = format!(
            "<html>\n<head>{noisy_style}</head>\n<body>\n<button style=\"{}\">Save</button>\n{noisy_svg}\n</body>\n</html>",
            "background: linear-gradient(90deg, red, blue); border-radius: 8px; padding: 12px; margin: 4px;".repeat(2)
        );
        let stripped = elide_svg_and_style_noise(&html);
        assert!(stripped.contains("<svg [elided:"));
        assert!(stripped.contains("<style [elided:"));
        assert!(stripped.contains("style=\"[elided:"));
        assert!(stripped.contains(">Save</button>"));
        assert!(stripped.len() < html.len() / 2);
        assert_eq!(compact_lossless(&html, ContentKind::Dom), minify_blank_lines(&stripped));
    }

    #[test]
    fn resolves_line_erase_csi_with_carriage_return_progress() {
        let spinner = "\x1b[36m⠋\x1b[0m Installing...\r\x1b[2K\x1b[36m⠙\x1b[0m Installing...\r\x1b[2K\x1b[32m✔\x1b[0m Installed\n";
        assert_eq!(strip_ansi(spinner), "✔ Installed\n");

        let erase_before_cr = "Thinking...\x1b[2K\rReady\n";
        assert_eq!(strip_ansi(erase_before_cr), "Ready\n");

        let erase_to_eol = "Very long previous progress line\rShort\x1b[K\nNext\rOk\x1b[0K\n";
        assert_eq!(strip_ansi(erase_to_eol), "Short\nOk\n");

        let cleared_lines = "header\n⠋ working...\x1b[2K\n⠙ working...\r\x1b[K\nfooter\n";
        assert_eq!(strip_ansi(cleared_lines), "header\nfooter\n");

        let only_cleared = "⠋ working...\r\x1b[2K\n";
        assert_eq!(strip_ansi(only_cleared), "");

        let crlf_untouched = "alpha\r\nbeta\r\n";
        assert_eq!(strip_ansi(crlf_untouched), "alpha\r\nbeta\r\n");
    }

    #[test]
    fn strip_ansi_cow_borrows_plain_text_and_strips_all_escape_families() {
        let plain = "plain text with unicode 🚀 and CRLF\r\n";
        let borrowed = strip_ansi_cow(plain);
        assert!(matches!(borrowed, Cow::Borrowed(_)));
        assert_eq!(borrowed.as_ref(), plain);

        // CSI SGR + private mode
        let csi = "\x1b[38;5;196mERR\x1b[0m \x1b[?25lhidden\x1b[?25h";
        assert_eq!(strip_ansi_cow(csi).as_ref(), "ERR hidden");

        // OSC 8 hyperlinks with BEL and ST terminators
        let osc_bel = "\x1b]8;;https://example.com\x07click here\x1b]8;;\x07";
        assert_eq!(strip_ansi_cow(osc_bel).as_ref(), "click here");
        let osc_st = "\x1b]0;Window Title\x1b\\body";
        assert_eq!(strip_ansi_cow(osc_st).as_ref(), "body");

        // DCS, APC, PM, SOS
        let ctrl_strings = concat!(
            "A",
            "\x1bP1$q\x1b\\",
            "B",
            "\x1b_G=1\x1b\\",
            "C",
            "\x1b^private\x1b\\",
            "D",
            "\x1bXsos\x1b\\",
            "E"
        );
        assert_eq!(strip_ansi_cow(ctrl_strings).as_ref(), "ABCDE");

        // ISO-2022 G0/G1 designation + 2-byte ESC
        let iso = "\x1b(Bhello \x1b)0world\x1b=";
        assert_eq!(strip_ansi_cow(iso).as_ref(), "hello world");

        // Unterminated OSC stops at newline instead of swallowing subsequent lines
        let unterminated = "\x1b]0;unclosed\nsafe line";
        assert_eq!(strip_ansi_cow(unterminated).as_ref(), "0;unclosed\nsafe line");
    }
}
