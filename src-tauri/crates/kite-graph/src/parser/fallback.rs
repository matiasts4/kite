//! Zero-dependency structural extractor for the 15 secondary file formats.
//!
//! Covers: `.java`, `.kt`, `.cs`, `.c`/`.cpp`/`.h`/`.hpp`, `.rb`, `.php`, `.swift`,
//! `.scala`, `.sh`, `.sql`, `.toml`, `.yaml`/`.yml`, `.json`, `.md`, `.css`/`.scss`.

use super::{
    hash_bytes, is_test_path, module_prefix_from_path, LanguageKind, ParsedFile, ParsedImport,
    ParsedSymbol, SymKind,
};

/// Structural line-based extractor for non-Tree-Sitter formats.
pub fn parse(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    let mut result = ParsedFile {
        language: LanguageKind::Fallback,
        is_test_file: is_test_path(rel_path),
        symbols: Vec::new(),
        imports: Vec::new(),
        calls: Vec::new(),
        type_rels: Vec::new(),
    };
    let text = match std::str::from_utf8(bytes) {
        Ok(t) => t,
        Err(_) => return result,
    };
    let ext = rel_path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let prefix = module_prefix_from_path(rel_path);
    let lines: Vec<&str> = text.lines().collect();

    for (idx, &raw_line) in lines.iter().enumerate() {
        let line_no = idx as u32 + 1;
        let trimmed = raw_line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("//")
            || trimmed.starts_with("/*")
            || (trimmed.starts_with('#') && !matches!(ext.as_str(), "md" | "sh" | "bash"))
        {
            continue;
        }
        match ext.as_str() {
            "md" => {
                if let Some(heading) = trimmed.strip_prefix('#') {
                    let title = heading.trim_start_matches('#').trim();
                    if !title.is_empty() {
                        push_sym(&mut result, &prefix, title, SymKind::Module, line_no, raw_line, true);
                    }
                }
            }
            "toml" => {
                if trimmed.starts_with('[') && trimmed.ends_with(']') {
                    let section = trimmed.trim_matches('[').trim_matches(']').trim();
                    if !section.is_empty() {
                        push_sym(&mut result, &prefix, section, SymKind::Module, line_no, raw_line, true);
                    }
                }
            }
            "yaml" | "yml" => {
                if !raw_line.starts_with(' ') && !raw_line.starts_with('\t') {
                    if let Some((key, _)) = trimmed.split_once(':') {
                        let k = key.trim();
                        if !k.is_empty() && is_ident_like(k) {
                            push_sym(&mut result, &prefix, k, SymKind::Const, line_no, raw_line, true);
                        }
                    }
                }
            }
            "json" => {
                let indent = raw_line.len() - raw_line.trim_start().len();
                if indent <= 2 && trimmed.starts_with('"') {
                    if let Some((k, _)) = trimmed[1..].split_once('"') {
                        if !k.is_empty() && trimmed.contains(':') {
                            push_sym(&mut result, &prefix, k, SymKind::Const, line_no, raw_line, true);
                        }
                    }
                }
            }
            "css" | "scss" => {
                if trimmed.ends_with('{') && (trimmed.starts_with('.') || trimmed.starts_with('#')) {
                    let sel = trimmed.trim_end_matches('{').trim();
                    let name = sel.split_whitespace().next().unwrap_or(sel);
                    if name.len() > 1 {
                        push_sym(&mut result, &prefix, name, SymKind::Const, line_no, raw_line, true);
                    }
                }
            }
            "sql" => {
                let upper = trimmed.to_ascii_uppercase();
                for kw in ["CREATE TABLE ", "CREATE VIEW ", "CREATE FUNCTION ", "CREATE INDEX "] {
                    if upper.starts_with(kw) {
                        let rest = &trimmed[kw.len()..];
                        let name = rest
                            .trim_start_matches("IF NOT EXISTS ")
                            .split(|c: char| c.is_whitespace() || c == '(')
                            .find(|s| !s.is_empty());
                        if let Some(n) = name {
                            let kind = if kw.contains("FUNCTION") {
                                SymKind::Function
                            } else {
                                SymKind::Struct
                            };
                            push_sym(&mut result, &prefix, n, kind, line_no, raw_line, true);
                        }
                    }
                }
            }
            _ => extract_code_line(&mut result, &prefix, trimmed, raw_line, line_no),
        }
    }
    result
}

fn extract_code_line(
    out: &mut ParsedFile,
    prefix: &str,
    trimmed: &str,
    raw_line: &str,
    line_no: u32,
) {
    if let Some(rest) = trimmed
        .strip_prefix("import ")
        .or_else(|| trimmed.strip_prefix("using "))
        .or_else(|| trimmed.strip_prefix("require "))
        .or_else(|| trimmed.strip_prefix("#include "))
    {
        let spec = rest
            .trim()
            .trim_end_matches(';')
            .trim_matches('"')
            .trim_matches('<')
            .trim_matches('>')
            .trim();
        if !spec.is_empty() {
            out.imports.push(ParsedImport {
                specifier: spec.to_string(),
                symbols: Vec::new(),
            });
        }
        return;
    }

    let stripped = trimmed
        .trim_start_matches("public ")
        .trim_start_matches("private ")
        .trim_start_matches("protected ")
        .trim_start_matches("internal ")
        .trim_start_matches("static ")
        .trim_start_matches("final ")
        .trim_start_matches("abstract ")
        .trim_start_matches("override ")
        .trim_start_matches("async ")
        .trim_start_matches("export ");

    let pairs = [
        ("class ", SymKind::Class),
        ("interface ", SymKind::Interface),
        ("struct ", SymKind::Struct),
        ("enum ", SymKind::Enum),
        ("trait ", SymKind::Trait),
        ("def ", SymKind::Function),
        ("func ", SymKind::Function),
        ("fun ", SymKind::Function),
        ("function ", SymKind::Function),
        ("object ", SymKind::Class),
        ("protocol ", SymKind::Interface),
    ];

    for (kw, kind) in pairs {
        if let Some(rest) = stripped.strip_prefix(kw) {
            let name: String = rest
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if name.len() >= 2 {
                let is_pub = trimmed.starts_with("public ") || trimmed.starts_with("export ");
                push_sym(out, prefix, &name, kind, line_no, raw_line, is_pub);
                return;
            }
        }
    }
}

fn push_sym(
    out: &mut ParsedFile,
    prefix: &str,
    name: &str,
    kind: SymKind,
    line_no: u32,
    raw_line: &str,
    is_exported: bool,
) {
    let hash = hash_bytes(raw_line.as_bytes());
    out.symbols.push(ParsedSymbol {
        name: name.to_string(),
        fqn: format!("{prefix}::{name}"),
        kind,
        start_line: line_no,
        end_line: line_no,
        sig_end_line: line_no,
        body_blake3: hash,
        sig_blake3: hash,
        is_exported,
        is_test: out.is_test_file && name.to_ascii_lowercase().contains("test"),
    });
}

fn is_ident_like(s: &str) -> bool {
    s.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}
