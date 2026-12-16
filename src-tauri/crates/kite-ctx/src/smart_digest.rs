//! Structural document distiller (`DocKind`, heading/breadcrumb chunks, BM25, `CachedStructure`).

use std::collections::{HashMap, HashSet};

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::output_budget::slice_utf8_prefix;

/// Current schema version for serialized [`CachedStructure`] sidecars.
pub const CACHED_STRUCTURE_VERSION: u32 = 1;

const SUB_CHUNK_TARGET_BYTES: usize = 1_500;
const BM25_K1: f64 = 1.5;
const BM25_B: f64 = 0.75;

/// Structural classification of a fetched or cached text document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DocKind {
    Json,
    Table,
    BuildLog,
    Markdown,
    Code,
    Diff,
    Flat,
}

impl DocKind {
    /// Stable lowercase identifier for telemetry and API responses.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Table => "table",
            Self::BuildLog => "build_log",
            Self::Markdown => "markdown",
            Self::Code => "code",
            Self::Diff => "diff",
            Self::Flat => "flat",
        }
    }
}

/// Indexed structural section or BM25 sub-chunk within a document.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DigestChunk {
    pub start_line: usize,
    pub end_line: usize,
    pub level: u8,
    pub heading: String,
    pub breadcrumb: String,
    pub preview: String,
    pub is_boilerplate: bool,
    pub has_code: bool,
    pub byte_start: usize,
    pub byte_end: usize,
}

/// Versioned structural index persisted alongside cached web documents.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CachedStructure {
    pub version: u32,
    pub text_len: usize,
    pub kind: DocKind,
    pub chunks: Vec<DigestChunk>,
    pub sub_chunks: Vec<DigestChunk>,
}

/// Pure-Rust HTML-to-Markdown distiller.
///
/// Strips non-content blocks (`<script>`, `<style>`, `<noscript>`, `<svg>`, `<nav>`,
/// `<footer>`, `<aside>`, `<template>`, and HTML comments), converts semantic blocks
/// and tables into clean Markdown, decodes HTML entities, and collapses blank lines.
pub fn html_to_markdown(html: &str) -> String {
    let mut parser = HtmlMarkdownConverter::new(html);
    parser.convert()
}

struct HtmlMarkdownConverter<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
    out: String,
    in_pre: bool,
    pre_fence_open: bool,
    in_blockquote: bool,
    table_rows: Vec<(Vec<String>, bool)>,
    current_row: Vec<String>,
    current_row_has_th: bool,
    in_table: bool,
    in_cell: bool,
    cell_buf: String,
    link_href: Option<String>,
    link_buf: String,
}

impl<'a> HtmlMarkdownConverter<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src,
            bytes: src.as_bytes(),
            pos: 0,
            out: String::with_capacity(src.len() / 2),
            in_pre: false,
            pre_fence_open: false,
            in_blockquote: false,
            table_rows: Vec::new(),
            current_row: Vec::new(),
            current_row_has_th: false,
            in_table: false,
            in_cell: false,
            cell_buf: String::new(),
            link_href: None,
            link_buf: String::new(),
        }
    }

    fn convert(&mut self) -> String {
        while self.pos < self.bytes.len() {
            if self.bytes[self.pos] == b'<' {
                if self.src[self.pos..].starts_with("<!--") {
                    if let Some(end_rel) = self.src[self.pos + 4..].find("-->") {
                        self.pos += 4 + end_rel + 3;
                    } else {
                        self.pos = self.bytes.len();
                    }
                    continue;
                }
                if let Some((tag_end, raw_tag)) = self.scan_tag() {
                    self.pos = tag_end;
                    self.handle_tag(raw_tag);
                    continue;
                }
            }

            let next_lt = memchr::memchr(b'<', &self.bytes[self.pos..])
                .map(|off| self.pos + off)
                .unwrap_or(self.bytes.len());
            let text_slice = &self.src[self.pos..next_lt];
            self.pos = next_lt;
            self.handle_text(text_slice);
        }

        if self.pre_fence_open {
            self.out.push_str("\n```\n");
            self.pre_fence_open = false;
            self.in_pre = false;
        }
        if self.in_table {
            self.flush_table();
        }

        normalize_markdown_whitespace(&self.out)
    }

    fn scan_tag(&self) -> Option<(usize, &'a str)> {
        let rest = &self.src[self.pos..];
        let b = rest.as_bytes();
        if b.len() < 2 || b[0] != b'<' {
            return None;
        }
        let next = b[1];
        if !(next.is_ascii_alphabetic() || next == b'/' || next == b'!' || next == b'?') {
            return None;
        }
        let mut i = 1;
        let mut quote: Option<u8> = None;
        while i < b.len() {
            let ch = b[i];
            if let Some(q) = quote {
                if ch == q {
                    quote = None;
                }
            } else if ch == b'"' || ch == b'\'' {
                quote = Some(ch);
            } else if ch == b'>' {
                return Some((self.pos + i + 1, &rest[1..i]));
            }
            i += 1;
        }
        None
    }

    fn handle_tag(&mut self, raw_tag: &str) {
        let trimmed = raw_tag.trim();
        if trimmed.is_empty() || trimmed.starts_with('!') || trimmed.starts_with('?') {
            return;
        }

        let is_closing = trimmed.starts_with('/');
        let is_self_closing = !is_closing && trimmed.ends_with('/');
        let inner = trimmed
            .trim_start_matches('/')
            .trim_end_matches('/')
            .trim();
        let name_end = inner
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(inner.len());
        let tag_name = inner[..name_end].to_ascii_lowercase();
        let attrs = &inner[name_end..];

        if !is_closing && !is_self_closing && is_raw_skip_tag(&tag_name) {
            self.skip_until_closing_raw(&tag_name);
            return;
        }
        if !is_closing && !is_self_closing && is_nested_skip_tag(&tag_name) {
            self.skip_nested_tag(&tag_name);
            return;
        }

        match tag_name.as_str() {
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let level = tag_name.as_bytes()[1] - b'0';
                if is_closing {
                    self.push_blank_line();
                } else {
                    self.push_blank_line();
                    for _ in 0..level {
                        self.push_target_char('#');
                    }
                    self.push_target_char(' ');
                }
            }
            "pre" => {
                if is_closing {
                    if self.pre_fence_open {
                        if !self.out.ends_with('\n') {
                            self.out.push('\n');
                        }
                        self.out.push_str("```\n\n");
                        self.pre_fence_open = false;
                    }
                    self.in_pre = false;
                } else {
                    self.push_blank_line();
                    self.in_pre = true;
                    self.pre_fence_open = true;
                    let lang = extract_code_lang(attrs).unwrap_or_default();
                    self.out.push_str("```");
                    self.out.push_str(&lang);
                    self.out.push('\n');
                }
            }
            "code" => {
                if self.in_pre {
                    if !is_closing && self.out.ends_with("```\n") {
                        if let Some(lang) = extract_code_lang(attrs) {
                            let base_len = self.out.len() - 1;
                            self.out.truncate(base_len);
                            self.out.push_str(&lang);
                            self.out.push('\n');
                        }
                    }
                } else if is_closing {
                    self.push_target_str("`");
                } else {
                    self.push_target_str("`");
                }
            }
            "p" | "div" | "section" | "article" | "header" | "main" => {
                if !self.in_pre && !self.in_cell {
                    self.push_blank_line();
                } else if self.in_cell && is_closing {
                    self.cell_buf.push(' ');
                }
            }
            "br" => {
                if self.in_cell {
                    self.cell_buf.push(' ');
                } else {
                    self.push_target_char('\n');
                    if self.in_blockquote {
                        self.push_target_str("> ");
                    }
                }
            }
            "hr" => {
                self.push_blank_line();
                self.push_target_str("---\n\n");
            }
            "ul" | "ol" => {
                self.push_blank_line();
            }
            "li" => {
                if is_closing {
                    self.ensure_newline();
                } else {
                    self.ensure_newline();
                    self.push_target_str("- ");
                }
            }
            "blockquote" => {
                if is_closing {
                    self.in_blockquote = false;
                    self.push_blank_line();
                } else {
                    self.push_blank_line();
                    self.in_blockquote = true;
                    self.push_target_str("> ");
                }
            }
            "table" => {
                if is_closing {
                    self.flush_table();
                    self.in_table = false;
                } else {
                    self.push_blank_line();
                    self.table_rows.clear();
                    self.current_row.clear();
                    self.current_row_has_th = false;
                    self.in_table = true;
                }
            }
            "tr" => {
                if !self.in_table {
                    return;
                }
                if is_closing {
                    if self.in_cell {
                        self.finish_cell();
                    }
                    if !self.current_row.is_empty() {
                        let row = std::mem::take(&mut self.current_row);
                        let has_th = self.current_row_has_th;
                        self.table_rows.push((row, has_th));
                    }
                    self.current_row_has_th = false;
                } else {
                    self.current_row.clear();
                    self.current_row_has_th = false;
                }
            }
            "th" | "td" => {
                if !self.in_table {
                    return;
                }
                if is_closing {
                    self.finish_cell();
                } else {
                    if self.in_cell {
                        self.finish_cell();
                    }
                    if tag_name == "th" {
                        self.current_row_has_th = true;
                    }
                    self.in_cell = true;
                    self.cell_buf.clear();
                }
            }
            "a" => {
                if is_closing {
                    if let Some(href) = self.link_href.take() {
                        let text = std::mem::take(&mut self.link_buf);
                        let clean_text = collapse_inline_ws(&text);
                        if clean_text.is_empty() {
                            // Ignore empty anchors (e.g. icon-only permalink anchors).
                        } else if is_allowed_link_href(&href) {
                            let md_link = format!("[{clean_text}]({href})");
                            self.push_target_str(&md_link);
                        } else {
                            self.push_target_str(&clean_text);
                        }
                    }
                } else if self.link_href.is_none() && !self.in_pre {
                    self.link_href = extract_attr(attrs, "href");
                    self.link_buf.clear();
                }
            }
            _ => {}
        }
    }

    fn handle_text(&mut self, raw_text: &str) {
        let decoded = decode_html_entities(raw_text);
        if self.in_pre {
            self.out.push_str(&decoded.replace("\r\n", "\n"));
            return;
        }
        let collapsed = collapse_inline_ws_preserving_edges(&decoded);
        if collapsed.is_empty() {
            return;
        }
        if self.link_href.is_some() {
            self.link_buf.push_str(&collapsed);
        } else if self.in_cell {
            self.cell_buf.push_str(&collapsed);
        } else {
            if collapsed == " "
                && (self.out.is_empty()
                    || self.out.ends_with('\n')
                    || self.out.ends_with(' ')
                    || self.out.ends_with("# "))
            {
                return;
            }
            self.out.push_str(&collapsed);
        }
    }

    fn finish_cell(&mut self) {
        self.in_cell = false;
        let cell = collapse_inline_ws(&self.cell_buf).replace('|', "\\|");
        self.cell_buf.clear();
        self.current_row.push(cell);
    }

    fn flush_table(&mut self) {
        if self.in_cell {
            self.finish_cell();
        }
        if !self.current_row.is_empty() {
            let row = std::mem::take(&mut self.current_row);
            let has_th = self.current_row_has_th;
            self.table_rows.push((row, has_th));
            self.current_row_has_th = false;
        }
        if self.table_rows.is_empty() {
            return;
        }

        let col_count = self
            .table_rows
            .iter()
            .map(|(r, _)| r.len())
            .max()
            .unwrap_or(0)
            .max(1);

        self.ensure_newline();
        for (idx, (row, has_th)) in self.table_rows.iter().enumerate() {
            self.out.push('|');
            for col in 0..col_count {
                let cell = row.get(col).map(String::as_str).unwrap_or("");
                self.out.push(' ');
                self.out.push_str(cell);
                self.out.push_str(" |");
            }
            self.out.push('\n');
            if idx == 0 && (*has_th || self.table_rows.len() > 1) {
                self.out.push('|');
                for _ in 0..col_count {
                    self.out.push_str(" --- |");
                }
                self.out.push('\n');
            }
        }
        self.out.push('\n');
        self.table_rows.clear();
    }

    fn push_target_char(&mut self, ch: char) {
        if self.link_href.is_some() {
            self.link_buf.push(ch);
        } else if self.in_cell {
            self.cell_buf.push(ch);
        } else {
            self.out.push(ch);
        }
    }

    fn push_target_str(&mut self, s: &str) {
        if self.link_href.is_some() {
            self.link_buf.push_str(s);
        } else if self.in_cell {
            self.cell_buf.push_str(s);
        } else {
            self.out.push_str(s);
        }
    }

    fn ensure_newline(&mut self) {
        if !self.out.is_empty() && !self.out.ends_with('\n') {
            self.out.push('\n');
        }
    }

    fn push_blank_line(&mut self) {
        if self.out.is_empty() {
            return;
        }
        if self.out.ends_with("\n\n") {
            return;
        }
        if self.out.ends_with('\n') {
            self.out.push('\n');
        } else {
            self.out.push_str("\n\n");
        }
    }

    fn skip_until_closing_raw(&mut self, tag_name: &str) {
        let lower_target = format!("</{tag_name}");
        while self.pos < self.bytes.len() {
            let Some(rel) = memchr::memchr(b'<', &self.bytes[self.pos..]) else {
                self.pos = self.bytes.len();
                return;
            };
            let idx = self.pos + rel;
            let rest = &self.src[idx..];
            if rest.len() >= lower_target.len()
                && rest.is_char_boundary(lower_target.len())
                && rest[..lower_target.len()].eq_ignore_ascii_case(&lower_target)
            {
                let after = rest.as_bytes().get(lower_target.len()).copied();
                if matches!(after, Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n'))
                {
                    if let Some(gt) = rest.find('>') {
                        self.pos = idx + gt + 1;
                        return;
                    }
                }
            }
            self.pos = idx + 1;
        }
    }

    fn skip_nested_tag(&mut self, tag_name: &str) {
        let mut depth = 1usize;
        while self.pos < self.bytes.len() && depth > 0 {
            let Some(rel) = memchr::memchr(b'<', &self.bytes[self.pos..]) else {
                self.pos = self.bytes.len();
                return;
            };
            self.pos += rel;
            if self.src[self.pos..].starts_with("<!--") {
                if let Some(end_rel) = self.src[self.pos + 4..].find("-->") {
                    self.pos += 4 + end_rel + 3;
                } else {
                    self.pos = self.bytes.len();
                }
                continue;
            }
            if let Some((tag_end, raw_tag)) = self.scan_tag() {
                self.pos = tag_end;
                let trimmed = raw_tag.trim();
                let is_closing = trimmed.starts_with('/');
                let is_self_closing = !is_closing && trimmed.ends_with('/');
                let inner = trimmed
                    .trim_start_matches('/')
                    .trim_end_matches('/')
                    .trim();
                let name_end = inner
                    .find(|c: char| c.is_ascii_whitespace())
                    .unwrap_or(inner.len());
                let name = &inner[..name_end];
                if name.eq_ignore_ascii_case(tag_name) {
                    if is_closing {
                        depth = depth.saturating_sub(1);
                    } else if !is_self_closing {
                        depth += 1;
                    }
                } else if !is_closing && !is_self_closing && is_raw_skip_tag(&name.to_ascii_lowercase())
                {
                    self.skip_until_closing_raw(&name.to_ascii_lowercase());
                }
            } else {
                self.pos += 1;
            }
        }
    }
}

fn is_raw_skip_tag(tag: &str) -> bool {
    matches!(tag, "script" | "style" | "noscript" | "template")
}

fn is_nested_skip_tag(tag: &str) -> bool {
    matches!(tag, "svg" | "nav" | "footer" | "aside")
}

fn is_allowed_link_href(href: &str) -> bool {
    let trimmed = href.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:") || lower.starts_with("vbscript:") || lower.starts_with("data:")
    {
        return false;
    }
    true
}

fn extract_attr(attrs: &str, name: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let bytes = attrs.as_bytes();
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(name) {
        let idx = search_from + rel;
        let before_ok = idx == 0 || bytes[idx - 1].is_ascii_whitespace();
        let after_name = idx + name.len();
        if before_ok && after_name < bytes.len() {
            let mut i = after_name;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'=' {
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i >= bytes.len() {
                    return None;
                }
                let raw_val = if bytes[i] == b'"' || bytes[i] == b'\'' {
                    let q = bytes[i];
                    let start = i + 1;
                    let end = attrs[start..]
                        .find(q as char)
                        .map(|p| start + p)
                        .unwrap_or(attrs.len());
                    &attrs[start..end]
                } else {
                    let start = i;
                    let end = attrs[start..]
                        .find(|c: char| c.is_ascii_whitespace())
                        .map(|p| start + p)
                        .unwrap_or(attrs.len());
                    &attrs[start..end]
                };
                return Some(decode_html_entities(raw_val.trim()));
            }
        }
        search_from = idx + name.len();
    }
    None
}

fn extract_code_lang(attrs: &str) -> Option<String> {
    let class_val = extract_attr(attrs, "class")?;
    for token in class_val.split_whitespace() {
        if let Some(lang) = token
            .strip_prefix("language-")
            .or_else(|| token.strip_prefix("lang-"))
        {
            let clean: String = lang
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '+')
                .collect();
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi_rel) = bytes[i + 1..].iter().take(16).position(|&b| b == b';') {
                let entity = &input[i + 1..i + 1 + semi_rel];
                if let Some(decoded) = decode_single_entity(entity) {
                    out.push_str(&decoded);
                    i += 1 + semi_rel + 1;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn decode_single_entity(entity: &str) -> Option<String> {
    let named = match entity {
        "amp" => Some("&"),
        "lt" => Some("<"),
        "gt" => Some(">"),
        "quot" => Some("\""),
        "apos" => Some("'"),
        "nbsp" => Some(" "),
        "mdash" => Some("—"),
        "ndash" => Some("–"),
        "hellip" => Some("…"),
        "copy" => Some("©"),
        "reg" => Some("®"),
        "trade" => Some("™"),
        "lsquo" => Some("‘"),
        "rsquo" => Some("’"),
        "ldquo" => Some("“"),
        "rdquo" => Some("”"),
        "bull" => Some("•"),
        "middot" => Some("·"),
        "laquo" => Some("«"),
        "raquo" => Some("»"),
        "times" => Some("×"),
        "divide" => Some("÷"),
        _ => None,
    };
    if let Some(s) = named {
        return Some(s.to_string());
    }
    if let Some(hex_str) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
        let cp = u32::from_str_radix(hex_str, 16).ok()?;
        if cp == 0 {
            return None;
        }
        return char::from_u32(cp).map(|c| c.to_string());
    }
    if let Some(dec_str) = entity.strip_prefix('#') {
        let cp = dec_str.parse::<u32>().ok()?;
        if cp == 0 {
            return None;
        }
        return char::from_u32(cp).map(|c| c.to_string());
    }
    None
}

fn collapse_inline_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_ws = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out.trim().to_string()
}

fn collapse_inline_ws_preserving_edges(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_ws = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

fn normalize_markdown_whitespace(raw: &str) -> String {
    let mut lines = Vec::new();
    let mut blank_run = 0usize;
    let mut in_fence: Option<(char, usize)> = None;

    for line in raw.lines() {
        let trimmed_end = line.trim_end();
        if let Some((f_char, f_len)) = in_fence {
            if is_closing_fence(trimmed_end, f_char, f_len) {
                in_fence = None;
            }
            lines.push(trimmed_end.to_string());
            blank_run = 0;
            continue;
        }
        if let Some((f_char, f_len)) = parse_opening_fence(trimmed_end) {
            in_fence = Some((f_char, f_len));
            lines.push(trimmed_end.to_string());
            blank_run = 0;
            continue;
        }

        let trimmed = trimmed_end.trim();
        if trimmed.is_empty() {
            blank_run += 1;
            if blank_run <= 1 && !lines.is_empty() {
                lines.push(String::new());
            }
        } else {
            blank_run = 0;
            lines.push(trimmed_end.trim_start_matches(' ').to_string());
        }
    }

    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

#[derive(Debug, Clone)]
struct LineSpan<'a> {
    line_no: usize,
    text: &'a str,
    byte_start: usize,
    byte_end: usize,
}

fn collect_line_spans(text: &str) -> Vec<LineSpan<'_>> {
    let mut spans = Vec::new();
    let mut offset = 0usize;
    let mut line_no = 1usize;
    for raw_line in text.split_inclusive('\n') {
        let stripped = raw_line.trim_end_matches(['\r', '\n']);
        spans.push(LineSpan {
            line_no,
            text: stripped,
            byte_start: offset,
            byte_end: offset + stripped.len(),
        });
        offset += raw_line.len();
        line_no += 1;
    }
    if spans.is_empty() && !text.is_empty() {
        spans.push(LineSpan {
            line_no: 1,
            text,
            byte_start: 0,
            byte_end: text.len(),
        });
    }
    spans
}

fn parse_opening_fence(line: &str) -> Option<(char, usize)> {
    let trimmed = strip_up_to_3_spaces(line);
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let rest = &trimmed[count..];
    if first == '`' && rest.contains('`') {
        return None;
    }
    Some((first, count))
}

fn is_closing_fence(line: &str, open_char: char, open_len: usize) -> bool {
    let trimmed = strip_up_to_3_spaces(line);
    let count = trimmed.chars().take_while(|&c| c == open_char).count();
    if count < open_len {
        return false;
    }
    trimmed[count..].trim().is_empty()
}

fn strip_up_to_3_spaces(line: &str) -> &str {
    let mut spaces = 0usize;
    for b in line.bytes() {
        if b == b' ' && spaces < 3 {
            spaces += 1;
        } else {
            break;
        }
    }
    &line[spaces..]
}

fn parse_atx_heading(line: &str) -> Option<(u8, String)> {
    let trimmed = strip_up_to_3_spaces(line);
    let level = trimmed.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let after = &trimmed[level..];
    if !after.is_empty() && !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    let mut title = after.trim();
    if let Some(stripped) = title.strip_suffix('#') {
        let candidate = stripped.trim_end_matches('#');
        if candidate.is_empty() || candidate.ends_with(' ') || candidate.ends_with('\t') {
            title = candidate.trim();
        }
    }
    if title.is_empty() {
        return None;
    }
    Some((level as u8, title.to_string()))
}

fn is_boilerplate_heading(heading: &str) -> bool {
    let norm = heading.trim().to_ascii_lowercase();
    matches!(
        norm.as_str(),
        "trait implementations"
            | "auto trait implementations"
            | "blanket implementations"
            | "references"
            | "bibliography"
            | "footnotes"
            | "see also"
            | "external links"
    )
}

fn classify_doc(text: &str, kind_hint: Option<&str>) -> DocKind {
    if let Some(hint) = kind_hint {
        let h = hint.to_ascii_lowercase();
        if h.contains("json") {
            return DocKind::Json;
        }
        if h.contains("diff") || h.contains("patch") {
            return DocKind::Diff;
        }
        if h.contains("csv") || h.contains("tsv") || h.contains("table") {
            return DocKind::Table;
        }
        if h.contains("markdown") || h.contains("md") || h.contains("html") {
            return DocKind::Markdown;
        }
        if h.contains("build") || h.contains("log") {
            return DocKind::BuildLog;
        }
        if h.contains("code")
            || h.contains("rust")
            || h.contains("typescript")
            || h.contains("javascript")
            || h.contains("python")
        {
            return DocKind::Code;
        }
    }

    let trimmed = text.trim();
    if (trimmed.starts_with('{') || trimmed.starts_with('['))
        && serde_json::from_str::<Value>(trimmed).is_ok()
    {
        return DocKind::Json;
    }

    let mut heading_lines = 0usize;
    let mut diff_markers = 0usize;
    let mut table_lines = 0usize;
    let mut log_lines = 0usize;
    let mut code_lines = 0usize;
    let mut sampled = 0usize;

    for line in text.lines().take(120) {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        sampled += 1;
        if parse_atx_heading(t).is_some() {
            heading_lines += 1;
        }
        if t.starts_with("diff --git ")
            || t.starts_with("--- a/")
            || t.starts_with("+++ b/")
            || t.starts_with("@@ ")
        {
            diff_markers += 1;
        }
        if (t.starts_with('|') && t.ends_with('|') && t.matches('|').count() >= 2)
            || t.matches('\t').count() >= 2
        {
            table_lines += 1;
        }
        if t.starts_with("Compiling ")
            || t.starts_with("error[E")
            || t.starts_with("warning:")
            || t.starts_with("test ") && t.ends_with("... ok")
            || t.contains("FAILED")
        {
            log_lines += 1;
        }
        if t.starts_with("pub fn ")
            || t.starts_with("fn ")
            || t.starts_with("impl ")
            || t.starts_with("import ")
            || t.starts_with("export ")
            || t.starts_with("def ")
            || t.starts_with("class ")
        {
            code_lines += 1;
        }
    }

    if diff_markers >= 2 {
        return DocKind::Diff;
    }
    if heading_lines >= 1 {
        return DocKind::Markdown;
    }
    if sampled > 0 && table_lines * 3 >= sampled {
        return DocKind::Table;
    }
    if log_lines >= 2 {
        return DocKind::BuildLog;
    }
    if code_lines >= 2 {
        return DocKind::Code;
    }
    DocKind::Flat
}

fn first_preview_line(lines: &[LineSpan<'_>], skip_first_heading: bool) -> String {
    let iter = lines.iter().skip(usize::from(skip_first_heading));
    for l in iter {
        let t = l.text.trim();
        if t.is_empty()
            || t.starts_with("```")
            || t.starts_with("~~~")
            || t == "---"
            || parse_atx_heading(t).is_some()
        {
            continue;
        }
        return slice_utf8_prefix(t, 140).trim().to_string();
    }
    String::new()
}

fn chunk_has_code(lines: &[LineSpan<'_>]) -> bool {
    lines.iter().any(|l| parse_opening_fence(l.text).is_some())
}

impl CachedStructure {
    /// Classify `text` and build a deterministic heading/breadcrumb + BM25 sub-chunk index.
    pub fn build(text: &str, kind_hint: Option<&str>) -> Self {
        let kind = classify_doc(text, kind_hint);
        let spans = collect_line_spans(text);
        if spans.is_empty() {
            return Self {
                version: CACHED_STRUCTURE_VERSION,
                text_len: text.len(),
                kind,
                chunks: Vec::new(),
                sub_chunks: Vec::new(),
            };
        }

        let mut heading_indices: Vec<(usize, u8, String)> = Vec::new();
        let mut in_fence: Option<(char, usize)> = None;
        for (idx, span) in spans.iter().enumerate() {
            if let Some((f_char, f_len)) = in_fence {
                if is_closing_fence(span.text, f_char, f_len) {
                    in_fence = None;
                }
                continue;
            }
            if let Some((f_char, f_len)) = parse_opening_fence(span.text) {
                in_fence = Some((f_char, f_len));
                continue;
            }
            if let Some((level, title)) = parse_atx_heading(span.text) {
                heading_indices.push((idx, level, title));
            }
        }

        let mut chunks = Vec::new();
        if heading_indices.is_empty() {
            let total_lines = spans.len();
            let block_lines = 40usize;
            for block in spans.chunks(block_lines) {
                let first = &block[0];
                let last = &block[block.len() - 1];
                let label = if total_lines <= block_lines {
                    "Document".to_string()
                } else {
                    format!("Lines {}-{}", first.line_no, last.line_no)
                };
                chunks.push(DigestChunk {
                    start_line: first.line_no,
                    end_line: last.line_no,
                    level: 0,
                    heading: label.clone(),
                    breadcrumb: label,
                    preview: first_preview_line(block, false),
                    is_boilerplate: false,
                    has_code: chunk_has_code(block),
                    byte_start: first.byte_start,
                    byte_end: last.byte_end,
                });
            }
        } else {
            // Optional preamble before first heading
            if heading_indices[0].0 > 0 {
                let slice = &spans[..heading_indices[0].0];
                if slice.iter().any(|s| !s.text.trim().is_empty()) {
                    let first = &slice[0];
                    let last = &slice[slice.len() - 1];
                    chunks.push(DigestChunk {
                        start_line: first.line_no,
                        end_line: last.line_no,
                        level: 0,
                        heading: "Introduction".to_string(),
                        breadcrumb: "Introduction".to_string(),
                        preview: first_preview_line(slice, false),
                        is_boilerplate: false,
                        has_code: chunk_has_code(slice),
                        byte_start: first.byte_start,
                        byte_end: last.byte_end,
                    });
                }
            }

            let mut stack: Vec<(u8, String)> = Vec::new();
            for (pos, &(start_idx, level, ref title)) in heading_indices.iter().enumerate() {
                while stack.last().is_some_and(|(l, _)| *l >= level) {
                    stack.pop();
                }
                stack.push((level, title.clone()));
                let breadcrumb = stack
                    .iter()
                    .map(|(_, t)| t.as_str())
                    .collect::<Vec<_>>()
                    .join(" > ");

                let end_idx = heading_indices
                    .get(pos + 1)
                    .map(|(next_i, _, _)| *next_i)
                    .unwrap_or(spans.len());
                let slice = &spans[start_idx..end_idx];
                let first = &slice[0];
                let last = &slice[slice.len() - 1];
                let boilerplate = is_boilerplate_heading(title)
                    || stack.iter().any(|(_, t)| is_boilerplate_heading(t));

                chunks.push(DigestChunk {
                    start_line: first.line_no,
                    end_line: last.line_no,
                    level,
                    heading: title.clone(),
                    breadcrumb,
                    preview: first_preview_line(slice, true),
                    is_boilerplate: boilerplate,
                    has_code: chunk_has_code(slice),
                    byte_start: first.byte_start,
                    byte_end: last.byte_end,
                });
            }
        }

        let sub_chunks = build_sub_chunks(&spans, &chunks);

        Self {
            version: CACHED_STRUCTURE_VERSION,
            text_len: text.len(),
            kind,
            chunks,
            sub_chunks,
        }
    }

    /// Validate that this cached structure strictly matches `text` without panicking on corrupt sidecars.
    pub fn applies_to(&self, text: &str) -> bool {
        if self.version != CACHED_STRUCTURE_VERSION || self.text_len != text.len() {
            return false;
        }
        validate_chunk_list(&self.chunks, text) && validate_chunk_list(&self.sub_chunks, text)
    }
}

fn validate_chunk_list(chunks: &[DigestChunk], text: &str) -> bool {
    let mut prev_end = 0usize;
    let mut prev_start_line = 0usize;
    for c in chunks {
        if c.start_line == 0 || c.start_line > c.end_line {
            return false;
        }
        if c.byte_start > c.byte_end || c.byte_end > text.len() {
            return false;
        }
        if !text.is_char_boundary(c.byte_start) || !text.is_char_boundary(c.byte_end) {
            return false;
        }
        if c.byte_start < prev_end || c.start_line < prev_start_line {
            return false;
        }
        prev_end = c.byte_end;
        prev_start_line = c.start_line;
    }
    true
}

fn build_sub_chunks(spans: &[LineSpan<'_>], chunks: &[DigestChunk]) -> Vec<DigestChunk> {
    let mut out = Vec::new();
    for chunk in chunks {
        let len = chunk.byte_end.saturating_sub(chunk.byte_start);
        if len <= SUB_CHUNK_TARGET_BYTES {
            out.push(chunk.clone());
            continue;
        }
        let s_idx = chunk.start_line.saturating_sub(1);
        let e_idx = chunk.end_line.min(spans.len());
        if s_idx >= e_idx {
            out.push(chunk.clone());
            continue;
        }

        let chunk_spans = &spans[s_idx..e_idx];
        let mut cursor = 0usize;
        while cursor < chunk_spans.len() {
            let first = &chunk_spans[cursor];
            let mut end_pos = cursor;
            while end_pos + 1 < chunk_spans.len() {
                let candidate_end = chunk_spans[end_pos + 1].byte_end;
                if candidate_end.saturating_sub(first.byte_start) > SUB_CHUNK_TARGET_BYTES {
                    break;
                }
                end_pos += 1;
            }
            let slice = &chunk_spans[cursor..=end_pos];
            let last = &slice[slice.len() - 1];
            out.push(DigestChunk {
                start_line: first.line_no,
                end_line: last.line_no,
                level: chunk.level,
                heading: chunk.heading.clone(),
                breadcrumb: chunk.breadcrumb.clone(),
                preview: first_preview_line(slice, cursor == 0 && chunk.level > 0),
                is_boilerplate: chunk.is_boilerplate,
                has_code: chunk_has_code(slice),
                byte_start: first.byte_start,
                byte_end: last.byte_end,
            });
            cursor = end_pos + 1;
        }
    }
    out
}

/// Truncate `text` to at most `max_bytes` UTF-8 bytes while closing any open CommonMark
/// triple-backtick or tilde code fence inside the remaining budget.
pub fn truncate_fence_safe(text: &str, max_bytes: usize) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    if text.len() <= max_bytes {
        return text.to_string();
    }

    let mut slice = slice_utf8_prefix(text, max_bytes);
    if let Some(nl) = slice.rfind('\n') {
        if nl > max_bytes / 2 {
            slice = &slice[..nl];
        }
    }

    let open = active_fence_at_end(slice);
    let Some((f_char, f_len)) = open else {
        return slice.trim_end_matches('\r').to_string();
    };

    let closing = format!("\n{}", f_char.to_string().repeat(f_len));
    if max_bytes <= closing.len() {
        return slice_utf8_prefix(text, max_bytes).to_string();
    }

    let avail = max_bytes - closing.len();
    let mut body = slice_utf8_prefix(text, avail);
    if let Some(nl) = body.rfind('\n') {
        if nl > avail / 2 {
            body = &body[..nl];
        }
    }
    body = body.trim_end_matches(['\r', '\n']);

    if let Some((c2, l2)) = active_fence_at_end(body) {
        let close2 = format!("\n{}", c2.to_string().repeat(l2));
        if body.len() + close2.len() <= max_bytes {
            return format!("{body}{close2}");
        }
        let body2 = slice_utf8_prefix(body, max_bytes.saturating_sub(close2.len()))
            .trim_end_matches(['\r', '\n']);
        if active_fence_at_end(body2).is_some() {
            return format!("{body2}{close2}");
        }
        return body2.to_string();
    }

    body.to_string()
}

fn active_fence_at_end(text: &str) -> Option<(char, usize)> {
    let mut in_fence: Option<(char, usize)> = None;
    for line in text.lines() {
        if let Some((f_char, f_len)) = in_fence {
            if is_closing_fence(line, f_char, f_len) {
                in_fence = None;
            }
        } else if let Some((f_char, f_len)) = parse_opening_fence(line) {
            in_fence = Some((f_char, f_len));
        }
    }
    in_fence
}

/// Render a compact structural outline (JSON schema summary or line-numbered heading map)
/// strictly within `max_bytes`.
pub fn render_structural_map(text: &str, structure: &CachedStructure, max_bytes: usize) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    if structure.kind == DocKind::Json {
        if let Ok(val) = serde_json::from_str::<Value>(text.trim()) {
            let rendered = render_json_schema(&val);
            return truncate_fence_safe(&rendered, max_bytes);
        }
    }

    if structure.chunks.is_empty() {
        return truncate_fence_safe(text, max_bytes);
    }

    let mut primary = Vec::new();
    let mut boilerplate = Vec::new();
    for chunk in &structure.chunks {
        let hashes = if chunk.level > 0 {
            format!("{} ", "#".repeat(chunk.level as usize))
        } else {
            String::new()
        };
        let header = format!("L{}-{} [{}{}]", chunk.start_line, chunk.end_line, hashes, chunk.heading);
        let line = if chunk.preview.is_empty() {
            header
        } else {
            format!("{header} — {}", chunk.preview)
        };
        if chunk.is_boilerplate {
            boilerplate.push(line);
        } else {
            primary.push(line);
        }
    }

    let mut out = String::new();
    for line in primary.into_iter().chain(boilerplate) {
        let needed = if out.is_empty() { line.len() } else { line.len() + 1 };
        if !out.is_empty() && out.len() + needed > max_bytes {
            break;
        }
        if out.is_empty() && line.len() > max_bytes {
            return truncate_fence_safe(&line, max_bytes);
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&line);
    }
    out
}

fn render_json_schema(val: &Value) -> String {
    let mut out = Vec::new();
    match val {
        Value::Object(map) => {
            out.push(format!("JSON Object ({} top-level keys):", map.len()));
            for (k, v) in map.iter().take(40) {
                out.push(format!("- {k}: {}", summarize_json_value(v)));
            }
            if map.len() > 40 {
                out.push(format!("... (+{} more keys)", map.len() - 40));
            }
        }
        Value::Array(arr) => {
            out.push(format!("JSON Array ({} items):", arr.len()));
            if let Some(first) = arr.first() {
                out.push(format!("Item schema: {}", summarize_json_value(first)));
            }
            for (idx, item) in arr.iter().take(5).enumerate() {
                let sample = serde_json::to_string(item).unwrap_or_default();
                out.push(format!("  [{idx}] {}", slice_utf8_prefix(&sample, 180)));
            }
        }
        other => {
            out.push(format!("JSON Value: {}", summarize_json_value(other)));
        }
    }
    out.join("\n")
}

fn summarize_json_value(val: &Value) -> String {
    match val {
        Value::Null => "null".to_string(),
        Value::Bool(b) => format!("bool ({b})"),
        Value::Number(n) => format!("number ({n})"),
        Value::String(s) => format!("string ({} chars): {:?}", s.chars().count(), slice_utf8_prefix(s, 60)),
        Value::Array(arr) => {
            let elem = arr
                .first()
                .map(json_type_tag)
                .unwrap_or("empty");
            format!("array<{elem}>[{}]", arr.len())
        }
        Value::Object(map) => {
            let keys: Vec<&str> = map.keys().take(8).map(String::as_str).collect();
            let suffix = if map.len() > 8 { ", …" } else { "" };
            format!("object({} keys: {}{suffix})", map.len(), keys.join(", "))
        }
    }
}

fn json_type_tag(val: &Value) -> &'static str {
    match val {
        Value::Null => "null",
        Value::Bool(_) => "bool",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// Score `structure.sub_chunks` against `query` using Okapi BM25 (`k1=1.5, b=0.75`) with
/// heading/breadcrumb boost, returning the highest-scoring passages within `max_bytes`.
pub fn query_bm25(
    text: &str,
    structure: &CachedStructure,
    query: &str,
    max_bytes: usize,
) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    let query_tokens = tokenize_bm25(query);
    if query_tokens.is_empty() {
        return slice_utf8_prefix(&format!("Empty query: {query}"), max_bytes).to_string();
    }

    let pool: &[DigestChunk] = if !structure.sub_chunks.is_empty() {
        &structure.sub_chunks
    } else {
        &structure.chunks
    };
    if pool.is_empty() || !structure.applies_to(text) {
        return truncate_fence_safe(text, max_bytes);
    }

    let doc_count = pool.len() as f64;
    let mut doc_tf: Vec<HashMap<String, usize>> = Vec::with_capacity(pool.len());
    let mut doc_lens: Vec<usize> = Vec::with_capacity(pool.len());
    let mut df: HashMap<String, usize> = HashMap::new();
    let unique_q: HashSet<&str> = query_tokens.iter().map(String::as_str).collect();

    for chunk in pool {
        let body = &text[chunk.byte_start..chunk.byte_end];
        let body_tokens = tokenize_bm25(body);
        let heading_tokens = tokenize_bm25(&chunk.breadcrumb);
        let mut tf: HashMap<String, usize> = HashMap::new();
        for tok in &body_tokens {
            *tf.entry(tok.clone()).or_insert(0) += 1;
        }
        // Weight heading/breadcrumb matches higher than raw body mentions.
        for tok in &heading_tokens {
            *tf.entry(tok.clone()).or_insert(0) += 3;
        }
        for q_tok in &unique_q {
            if tf.contains_key(*q_tok) {
                *df.entry((*q_tok).to_string()).or_insert(0) += 1;
            }
        }
        doc_lens.push(body_tokens.len().max(1));
        doc_tf.push(tf);
    }

    let avgdl = (doc_lens.iter().sum::<usize>() as f64 / doc_count).max(1.0);
    let mut scored: Vec<(usize, f64)> = Vec::new();
    for (idx, chunk) in pool.iter().enumerate() {
        let dl = doc_lens[idx] as f64;
        let tf_map = &doc_tf[idx];
        let mut score = 0.0f64;
        for q_tok in &unique_q {
            let tf = *tf_map.get(*q_tok).unwrap_or(&0) as f64;
            if tf == 0.0 {
                continue;
            }
            let n_qi = *df.get(*q_tok).unwrap_or(&0) as f64;
            let idf = ((doc_count - n_qi + 0.5) / (n_qi + 0.5) + 1.0).ln();
            let norm = tf * (BM25_K1 + 1.0)
                / (tf + BM25_K1 * (1.0 - BM25_B + BM25_B * (dl / avgdl)));
            score += idf * norm;
        }
        if score > 0.0 {
            if chunk.is_boilerplate {
                score *= 0.65;
            }
            scored.push((idx, score));
        }
    }

    if scored.is_empty() {
        return slice_utf8_prefix(&format!("No passages matched query: {query}"), max_bytes)
            .to_string();
    }

    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });

    let mut out = String::new();
    for (idx, _) in scored {
        let chunk = &pool[idx];
        let snippet = text[chunk.byte_start..chunk.byte_end].trim();
        let entry = format!(
            "[L{}-{}] {}\n{}",
            chunk.start_line, chunk.end_line, chunk.breadcrumb, snippet
        );
        let sep_len = if out.is_empty() { 0 } else { 2 };
        if !out.is_empty() && out.len() + sep_len >= max_bytes {
            break;
        }
        if out.len() + sep_len + entry.len() <= max_bytes {
            if !out.is_empty() {
                out.push_str("\n\n");
            }
            out.push_str(&entry);
        } else {
            let remaining = max_bytes - out.len() - sep_len;
            if remaining >= 80 || out.is_empty() {
                if !out.is_empty() {
                    out.push_str("\n\n");
                }
                out.push_str(&truncate_fence_safe(&entry, remaining));
            }
            break;
        }
    }
    out
}

fn tokenize_bm25(input: &str) -> Vec<String> {
    let tokens: Vec<String> = input
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.len() >= 2)
        .collect();
    if !tokens.is_empty() {
        return tokens;
    }
    input
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Extract a full logical section matching `section_query` (case-insensitive exact -> prefix -> substring)
/// within `max_bytes` using fence-safe truncation.
pub fn extract_section(
    text: &str,
    structure: &CachedStructure,
    section_query: &str,
    max_bytes: usize,
) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    let needle = section_query.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return slice_utf8_prefix("Section query must not be empty", max_bytes).to_string();
    }
    if structure.chunks.is_empty() || !structure.applies_to(text) {
        return truncate_fence_safe(text, max_bytes);
    }

    let chunks = &structure.chunks;
    let found_idx = chunks
        .iter()
        .position(|c| c.heading.to_ascii_lowercase() == needle)
        .or_else(|| {
            chunks
                .iter()
                .position(|c| c.breadcrumb.to_ascii_lowercase() == needle)
        })
        .or_else(|| {
            chunks
                .iter()
                .position(|c| c.heading.to_ascii_lowercase().starts_with(&needle))
        })
        .or_else(|| {
            chunks.iter().position(|c| {
                c.heading.to_ascii_lowercase().contains(&needle)
                    || c.breadcrumb.to_ascii_lowercase().contains(&needle)
            })
        });

    let Some(start_idx) = found_idx else {
        return slice_utf8_prefix(&format!("Section not found: {section_query}"), max_bytes)
            .to_string();
    };

    let root = &chunks[start_idx];
    let mut end_idx = start_idx;
    if root.level > 0 {
        while end_idx + 1 < chunks.len() && chunks[end_idx + 1].level > root.level {
            end_idx += 1;
        }
    }
    let last = &chunks[end_idx];
    let body = &text[root.byte_start..last.byte_end];
    let header = format!(
        "L{}-{} {}\n\n{}",
        root.start_line, last.end_line, root.breadcrumb, body
    );
    truncate_fence_safe(&header, max_bytes)
}

/// Regex line search (with literal fallback for invalid regex patterns), annotating each match
/// with `L<n>` and its enclosing heading breadcrumb, strictly bounded by `max_bytes`.
pub fn find_matches(
    text: &str,
    structure: &CachedStructure,
    pattern: &str,
    max_bytes: usize,
) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    let trimmed = pattern.trim();
    if trimmed.is_empty() {
        return slice_utf8_prefix("Find pattern must not be empty", max_bytes).to_string();
    }

    let re = Regex::new(trimmed).unwrap_or_else(|_| {
        RegexBuilder::new(&regex::escape(trimmed))
            .case_insensitive(true)
            .build()
            .expect("escaped literal regex always compiles")
    });

    let mut out = String::new();
    let mut match_count = 0usize;
    for (idx, line) in text.lines().enumerate() {
        if !re.is_match(line) {
            continue;
        }
        match_count += 1;
        let line_no = idx + 1;
        let breadcrumb = structure
            .chunks
            .iter()
            .find(|c| line_no >= c.start_line && line_no <= c.end_line)
            .map(|c| c.breadcrumb.as_str())
            .unwrap_or("");
        let row = if breadcrumb.is_empty() {
            format!("L{line_no}: {line}")
        } else {
            format!("L{line_no} [{breadcrumb}]: {line}")
        };
        let sep = usize::from(!out.is_empty());
        if !out.is_empty() && out.len() + sep + row.len() > max_bytes {
            break;
        }
        if out.is_empty() && row.len() > max_bytes {
            return slice_utf8_prefix(&row, max_bytes).to_string();
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&row);
    }

    if match_count == 0 {
        return slice_utf8_prefix(&format!("No matches for pattern: {pattern}"), max_bytes)
            .to_string();
    }
    out
}

/// Slice 1-indexed inclusive lines (`"A-B"` or `"A"`) formatted as `L<n>: <line>` within `max_bytes`.
pub fn slice_lines(text: &str, range_spec: &str, max_bytes: usize) -> Result<String, String> {
    let trimmed = range_spec.trim();
    if trimmed.is_empty() {
        return Err("lines specification cannot be empty".to_string());
    }
    let (start, end) = if let Some((a, b)) = trimmed.split_once('-') {
        let s: usize = a
            .trim()
            .parse()
            .map_err(|_| format!("invalid start line in '{range_spec}'"))?;
        let e: usize = b
            .trim()
            .parse()
            .map_err(|_| format!("invalid end line in '{range_spec}'"))?;
        (s, e)
    } else {
        let s: usize = trimmed
            .parse()
            .map_err(|_| format!("invalid line number '{range_spec}'"))?;
        (s, s)
    };

    if start == 0 || end < start {
        return Err(format!("invalid 1-indexed line range '{range_spec}'"));
    }
    if max_bytes == 0 {
        return Ok(String::new());
    }

    let mut out = String::new();
    for (idx, line) in text.lines().enumerate() {
        let line_no = idx + 1;
        if line_no < start {
            continue;
        }
        if line_no > end {
            break;
        }
        let row = format!("L{line_no}: {line}");
        let sep = usize::from(!out.is_empty());
        if !out.is_empty() && out.len() + sep + row.len() > max_bytes {
            break;
        }
        if out.is_empty() && row.len() > max_bytes {
            return Ok(slice_utf8_prefix(&row, max_bytes).to_string());
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&row);
    }

    if out.is_empty() {
        return Ok(slice_utf8_prefix(
            &format!("No lines in range {start}-{end}"),
            max_bytes,
        )
        .to_string());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_to_markdown_strips_noise_and_converts_structure() {
        let html = r##"<!doctype html>
<html>
<head>
  <title>Ignored</title>
  <style>.hidden { display: none; }</style>
  <script>const x = "<p>not content</p>";</script>
</head>
<body>
  <nav><a href="/home">Home</a><a href="/docs">Docs</a></nav>
  <!-- secret comment -->
  <aside>Sidebar junk</aside>
  <main>
    <h1>Kite &amp; Context Engine</h1>
    <p>Visit <a href="https://example.com/guide">the guide</a> or <a href="javascript:void(0)">click here</a> or <a href="#top">top</a>.</p>
    <pre><code class="language-rust">fn main() { println!("hi &lt;world&gt;"); }</code></pre>
    <table>
      <tr><th>Flag</th><th>Meaning</th></tr>
      <tr><td>--fast</td><td>Low latency &mdash; 10ms</td></tr>
    </table>
    <ul><li>Item &#39;one&#39;</li><li>Item &#x32;</li></ul>
  </main>
  <footer>Copyright 2026</footer>
</body>
</html>"##;

        let md = html_to_markdown(html);
        assert!(!md.contains("not content"));
        assert!(!md.contains("display: none"));
        assert!(!md.contains("Sidebar junk"));
        assert!(!md.contains("Copyright 2026"));
        assert!(!md.contains("secret comment"));
        assert!(!md.contains("Home"));
        assert!(md.contains("# Kite & Context Engine"));
        assert!(md.contains("[the guide](https://example.com/guide)"));
        assert!(md.contains("click here"));
        assert!(!md.contains("javascript:void(0)"));
        assert!(!md.contains("(#top)"));
        assert!(md.contains("```rust\nfn main() { println!(\"hi <world>\"); }\n```"));
        assert!(md.contains("| Flag | Meaning |\n| --- | --- |\n| --fast | Low latency — 10ms |"));
        assert!(md.contains("- Item 'one'"));
        assert!(md.contains("- Item 2"));
    }

    #[test]
    fn json_schema_map_summarizes_keys_and_arrays() {
        let json = r#"{
            "status": "ok",
            "count": 42,
            "items": [
                {"id": 1, "name": "alpha"},
                {"id": 2, "name": "beta"}
            ]
        }"#;
        let structure = CachedStructure::build(json, Some("application/json"));
        assert_eq!(structure.kind, DocKind::Json);
        let map = render_structural_map(json, &structure, 4096);
        assert!(map.contains("JSON Object (3 top-level keys):"));
        assert!(map.contains("- status: string"));
        assert!(map.contains("- count: number (42)"));
        assert!(map.contains("- items: array<object>[2]"));
    }

    #[test]
    fn cached_structure_applies_to_rejects_corrupted_sidecars() {
        let doc = "# Title\n\nAlpha line\n\n## Sub\n\nHéllo world 🌍\n";
        let valid = CachedStructure::build(doc, None);
        assert!(valid.applies_to(doc));

        let mut bad_ver = valid.clone();
        bad_ver.version = 99;
        assert!(!bad_ver.applies_to(doc));

        let mut bad_len = valid.clone();
        bad_len.text_len += 1;
        assert!(!bad_len.applies_to(doc));

        let mut bad_boundary = valid.clone();
        let emoji_pos = doc.find('🌍').unwrap();
        bad_boundary.chunks[1].byte_end = emoji_pos + 1; // mid-UTF8 codepoint
        assert!(!bad_boundary.applies_to(doc));

        let mut bad_order = valid.clone();
        bad_order.chunks[1].byte_start = bad_order.chunks[0].byte_end - 1;
        assert!(!bad_order.applies_to(doc));
    }

    #[test]
    fn bm25_extract_section_find_and_slice_lines_work_accurately() {
        let mut doc = String::from("# Reference Guide\n\nIntro paragraph.\n\n## Authentication\n\nUse bearer tokens.\n\n### Rotation\n\nRotate keys every 30 days.\n\n");
        for i in 0..35 {
            doc.push_str(&format!(
                "Filler paragraph {i} discussing unrelated telemetry buffers and transport framing.\n"
            ));
        }
        doc.push_str("\n## Trait Implementations\n\nImpl Debug for Foo.\n\n## Quotas\n\nBuried fact: rate limit bursts are capped at 480 requests per minute.\n");

        let structure = CachedStructure::build(&doc, Some("markdown"));
        assert!(structure.applies_to(&doc));
        assert!(structure
            .chunks
            .iter()
            .any(|c| c.heading == "Trait Implementations" && c.is_boilerplate));

        let map = render_structural_map(&doc, &structure, 4096);
        assert!(map.contains("[## Authentication]"));
        assert!(map.contains("[## Quotas]"));
        assert!(map.find("[## Quotas]").unwrap() < map.find("[## Trait Implementations]").unwrap());

        let bm25 = query_bm25(&doc, &structure, "480 requests minute rate limit", 1500);
        assert!(bm25.contains("Quotas"));
        assert!(bm25.contains("480 requests per minute"));

        let sec = extract_section(&doc, &structure, "Authentication", 2000);
        assert!(sec.contains("Use bearer tokens."));
        assert!(sec.contains("Rotate keys every 30 days."));

        let matches = find_matches(&doc, &structure, r"capped at \d+ requests", 2000);
        assert!(matches.contains("[Reference Guide > Quotas]:"));
        assert!(matches.contains("480 requests"));

        let invalid_re_matches = find_matches(&doc, &structure, "[unclosed", 2000);
        assert!(invalid_re_matches.contains("No matches"));

        let sliced = slice_lines(&doc, "5-7", 2000).unwrap();
        assert!(sliced.contains("L5: ## Authentication"));
        assert!(sliced.contains("L7: Use bearer tokens."));
    }

    #[test]
    fn truncate_fence_safe_closes_open_commonmark_fences() {
        let md = "# Code\n\n```rust\nfn one() {}\nfn two() {}\nfn three() {}\nfn four() {}\n```\n";
        let truncated = truncate_fence_safe(md, 42);
        assert!(truncated.len() <= 42);
        assert_eq!(truncated.matches("```").count() % 2, 0);
        assert!(truncated.ends_with("```"));

        let tilde_md = "~~~~python\nprint(1)\nprint(2)\nprint(3)\n~~~~\n";
        let truncated_tilde = truncate_fence_safe(tilde_md, 28);
        assert!(truncated_tilde.len() <= 28);
        assert!(truncated_tilde.ends_with("~~~~"));
    }
}
