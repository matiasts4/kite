//! Multi-language symbol, import, call, and type-relation extraction.

pub mod fallback;
pub mod go;
pub mod python;
pub mod rust;
pub mod typescript;

use crate::csr::EdgeKind;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tree_sitter::Node;

/// Supported source language grammar classification.
#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum LanguageKind {
    Rust = 0,
    TypeScript = 1,
    Tsx = 2,
    JavaScript = 3,
    Python = 4,
    Go = 5,
    Fallback = 6,
}

impl LanguageKind {
    /// Detect language from a workspace-relative path. Returns `None` for unsupported extensions.
    pub fn from_path(rel_path: &str) -> Option<Self> {
        let ext = rel_path
            .rsplit('.')
            .next()
            .filter(|e| e.len() < rel_path.len())?
            .to_ascii_lowercase();
        match ext.as_str() {
            "rs" => Some(Self::Rust),
            "ts" | "mts" | "cts" => Some(Self::TypeScript),
            "tsx" => Some(Self::Tsx),
            "js" | "jsx" | "mjs" | "cjs" => Some(Self::JavaScript),
            "py" | "pyi" => Some(Self::Python),
            "go" => Some(Self::Go),
            "java" | "kt" | "kts" | "cs" | "c" | "cc" | "cpp" | "cxx" | "h" | "hpp" | "rb"
            | "php" | "swift" | "scala" | "sh" | "bash" | "sql" | "toml" | "yaml" | "yml"
            | "json" | "md" | "css" | "scss" => Some(Self::Fallback),
            _ => None,
        }
    }

    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Rust),
            1 => Some(Self::TypeScript),
            2 => Some(Self::Tsx),
            3 => Some(Self::JavaScript),
            4 => Some(Self::Python),
            5 => Some(Self::Go),
            6 => Some(Self::Fallback),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Rust => "rust",
            Self::TypeScript => "typescript",
            Self::Tsx => "tsx",
            Self::JavaScript => "javascript",
            Self::Python => "python",
            Self::Go => "go",
            Self::Fallback => "fallback",
        }
    }
}

/// Normalized symbol kind across all languages.
#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SymKind {
    Function = 0,
    Method = 1,
    Struct = 2,
    Enum = 3,
    Trait = 4,
    Interface = 5,
    Class = 6,
    TypeAlias = 7,
    Const = 8,
    Module = 9,
    Test = 10,
}

impl SymKind {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Function),
            1 => Some(Self::Method),
            2 => Some(Self::Struct),
            3 => Some(Self::Enum),
            4 => Some(Self::Trait),
            5 => Some(Self::Interface),
            6 => Some(Self::Class),
            7 => Some(Self::TypeAlias),
            8 => Some(Self::Const),
            9 => Some(Self::Module),
            10 => Some(Self::Test),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Function => "function",
            Self::Method => "method",
            Self::Struct => "struct",
            Self::Enum => "enum",
            Self::Trait => "trait",
            Self::Interface => "interface",
            Self::Class => "class",
            Self::TypeAlias => "type_alias",
            Self::Const => "const",
            Self::Module => "module",
            Self::Test => "test",
        }
    }

    pub fn is_type_like(self) -> bool {
        matches!(
            self,
            Self::Struct | Self::Enum | Self::Trait | Self::Interface | Self::Class | Self::TypeAlias
        )
    }
}

/// Extracted symbol definition inside a single file.
#[derive(Clone, Debug)]
pub struct ParsedSymbol {
    pub name: String,
    pub fqn: String,
    pub kind: SymKind,
    pub start_line: u32,
    pub end_line: u32,
    pub sig_end_line: u32,
    pub body_blake3: [u8; 32],
    pub sig_blake3: [u8; 32],
    pub is_exported: bool,
    pub is_test: bool,
}

/// Extracted import/use/require dependency.
#[derive(Clone, Debug)]
pub struct ParsedImport {
    pub specifier: String,
    pub symbols: Vec<String>,
}

/// Extracted call-site reference.
#[derive(Clone, Debug)]
pub struct ParsedCall {
    pub caller_fqn_idx: Option<usize>,
    pub callee_name: String,
}

/// Extracted type relationship (`Implements`, `Inherits`, `TypeRef`).
#[derive(Clone, Debug)]
pub struct ParsedTypeRel {
    pub src_fqn_idx: usize,
    pub target_name: String,
    pub kind: EdgeKind,
}

/// Complete extraction result for a single source file.
#[derive(Clone, Debug)]
pub struct ParsedFile {
    pub language: LanguageKind,
    pub is_test_file: bool,
    pub symbols: Vec<ParsedSymbol>,
    pub imports: Vec<ParsedImport>,
    pub calls: Vec<ParsedCall>,
    pub type_rels: Vec<ParsedTypeRel>,
}

/// Dispatch source parsing to the native Tree-Sitter grammar or structural fallback.
pub fn parse_source(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    let lang = LanguageKind::from_path(rel_path).unwrap_or(LanguageKind::Fallback);
    match lang {
        LanguageKind::Rust => rust::parse(rel_path, bytes),
        LanguageKind::TypeScript => typescript::parse_ts(rel_path, bytes),
        LanguageKind::Tsx => typescript::parse_tsx(rel_path, bytes),
        LanguageKind::JavaScript => typescript::parse_js(rel_path, bytes),
        LanguageKind::Python => python::parse(rel_path, bytes),
        LanguageKind::Go => go::parse(rel_path, bytes),
        LanguageKind::Fallback => fallback::parse(rel_path, bytes),
    }
}

pub(crate) fn hash_bytes(bytes: &[u8]) -> [u8; 32] {
    *blake3::hash(bytes).as_bytes()
}

pub(crate) fn node_text<'a>(node: Node<'_>, src: &'a [u8]) -> &'a str {
    node.utf8_text(src).unwrap_or("")
}

pub(crate) fn line_span(node: Node<'_>) -> (u32, u32) {
    let start = node.start_position().row as u32 + 1;
    let end = (node.end_position().row as u32 + 1).max(start);
    (start, end)
}

pub(crate) fn sig_end_and_hash(node: Node<'_>, src: &[u8]) -> (u32, [u8; 32]) {
    let start_byte = node.start_byte();
    let end_byte = node.end_byte().min(src.len());
    let slice = &src[start_byte..end_byte];
    let mut sig_len = slice.len();
    for (i, &b) in slice.iter().enumerate() {
        if b == b'{' || b == b';' {
            sig_len = i;
            break;
        }
        if b == b'\n' && i > 0 && slice.get(i.saturating_sub(1)) != Some(&b',') {
            sig_len = i;
            break;
        }
    }
    let sig_slice = &slice[..sig_len];
    let newlines = sig_slice.iter().filter(|&&b| b == b'\n').count() as u32;
    let sig_end_line = node.start_position().row as u32 + 1 + newlines;
    (sig_end_line, hash_bytes(sig_slice))
}

pub(crate) fn is_test_path(rel_path: &str) -> bool {
    let norm = rel_path.replace('\\', "/").to_ascii_lowercase();
    let file_name = norm.rsplit('/').next().unwrap_or(&norm);
    norm.contains("/tests/")
        || norm.contains("/__tests__/")
        || norm.starts_with("tests/")
        || file_name.ends_with("_test.rs")
        || file_name.ends_with("_tests.rs")
        || file_name == "tests.rs"
        || file_name.ends_with(".test.ts")
        || file_name.ends_with(".spec.ts")
        || file_name.ends_with(".test.tsx")
        || file_name.ends_with(".spec.tsx")
        || file_name.ends_with(".test.js")
        || file_name.ends_with(".spec.js")
        || file_name.ends_with("_test.go")
        || file_name.starts_with("test_") && file_name.ends_with(".py")
        || file_name.ends_with("_test.py")
}

pub(crate) fn module_prefix_from_path(rel_path: &str) -> String {
    let norm = rel_path.replace('\\', "/");
    let no_ext = norm
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(&norm);
    no_ext.trim_end_matches("/mod").trim_end_matches("/index").to_string()
}

pub(crate) fn last_call_ident(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('!');
    let ident = trimmed
        .rsplit(|c: char| matches!(c, '.' | ':' | '?' | '(' | ' '))
        .find(|s| !s.is_empty())?;
    let clean: String = ident
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$')
        .collect();
    if clean.len() < 2 {
        return None;
    }
    Some(clean)
}

pub(crate) fn push_unique_call(
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(Option<usize>, String)>,
    caller: Option<usize>,
    callee: String,
) {
    if callee.is_empty() {
        return;
    }
    if seen.insert((caller, callee.clone())) {
        calls.push(ParsedCall {
            caller_fqn_idx: caller,
            callee_name: callee,
        });
    }
}

pub(crate) fn build_symbol(
    name: String,
    fqn: String,
    kind: SymKind,
    node: Node<'_>,
    src: &[u8],
    is_exported: bool,
    is_test: bool,
) -> ParsedSymbol {
    let (start_line, end_line) = line_span(node);
    let (sig_end_line, sig_blake3) = sig_end_and_hash(node, src);
    let body_blake3 = hash_bytes(&src[node.start_byte()..node.end_byte().min(src.len())]);
    ParsedSymbol {
        name,
        fqn,
        kind,
        start_line,
        end_line,
        sig_end_line,
        body_blake3,
        sig_blake3,
        is_exported,
        is_test,
    }
}
