//! Native Tree-Sitter extractor for Go source files.

use super::{
    build_symbol, is_test_path, last_call_ident, module_prefix_from_path, node_text,
    push_unique_call, LanguageKind, ParsedFile, ParsedImport, SymKind,
};
use std::collections::HashSet;
use tree_sitter::{Node, Parser};

/// Parse a Go source file using `tree-sitter-go`.
pub fn parse(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    let mut parser = Parser::new();
    let mut result = ParsedFile {
        language: LanguageKind::Go,
        is_test_file: is_test_path(rel_path),
        symbols: Vec::new(),
        imports: Vec::new(),
        calls: Vec::new(),
        type_rels: Vec::new(),
    };
    if parser.set_language(&tree_sitter_go::LANGUAGE.into()).is_err() {
        return result;
    }
    let Some(tree) = parser.parse(bytes, None) else {
        return result;
    };
    let prefix = module_prefix_from_path(rel_path);
    let mut seen_calls = HashSet::new();
    let mut ctx = GoCtx {
        src: bytes,
        prefix: &prefix,
        out: &mut result,
        seen_calls: &mut seen_calls,
    };
    ctx.walk(tree.root_node());
    result
}

struct GoCtx<'a> {
    src: &'a [u8],
    prefix: &'a str,
    out: &'a mut ParsedFile,
    seen_calls: &'a mut HashSet<(Option<usize>, String)>,
}

impl<'a> GoCtx<'a> {
    fn walk(&mut self, node: Node<'_>) {
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            match child.kind() {
                "import_declaration" => {
                    self.extract_imports(child);
                }
                "function_declaration" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let is_test = name.starts_with("Test")
                            || name.starts_with("Benchmark")
                            || name.starts_with("Example");
                        if is_test {
                            self.out.is_test_file = true;
                        }
                        let kind = if is_test {
                            SymKind::Test
                        } else {
                            SymKind::Function
                        };
                        let exported = name.chars().next().is_some_and(|c| c.is_ascii_uppercase());
                        let fqn = format!("{}::{name}", self.prefix);
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name, fqn, kind, child, self.src, exported, is_test,
                        ));
                        if let Some(body) = child.child_by_field_name("body") {
                            self.walk_calls(body, Some(idx));
                        }
                    }
                }
                "method_declaration" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let recv = child
                            .child_by_field_name("receiver")
                            .map(|r| extract_receiver_type(node_text(r, self.src)))
                            .unwrap_or_default();
                        let fqn = if recv.is_empty() {
                            format!("{}::{name}", self.prefix)
                        } else {
                            format!("{recv}::{name}")
                        };
                        let exported = name.chars().next().is_some_and(|c| c.is_ascii_uppercase());
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name,
                            fqn,
                            SymKind::Method,
                            child,
                            self.src,
                            exported,
                            false,
                        ));
                        if let Some(body) = child.child_by_field_name("body") {
                            self.walk_calls(body, Some(idx));
                        }
                    }
                }
                "type_declaration" => {
                    let mut tc = child.walk();
                    for spec in child.named_children(&mut tc) {
                        if spec.kind() != "type_spec" {
                            continue;
                        }
                        if let Some(name) = field_text(spec, "name", self.src) {
                            let kind = spec
                                .child_by_field_name("type")
                                .map(|t| match t.kind() {
                                    "struct_type" => SymKind::Struct,
                                    "interface_type" => SymKind::Interface,
                                    _ => SymKind::TypeAlias,
                                })
                                .unwrap_or(SymKind::TypeAlias);
                            let exported = name.chars().next().is_some_and(|c| c.is_ascii_uppercase());
                            let fqn = format!("{}::{name}", self.prefix);
                            self.out.symbols.push(build_symbol(
                                name, fqn, kind, spec, self.src, exported, false,
                            ));
                        }
                    }
                }
                "const_declaration" | "var_declaration" => {
                    let mut cc = child.walk();
                    for spec in child.named_children(&mut cc) {
                        if spec.kind() == "const_spec" {
                            if let Some(name) = field_text(spec, "name", self.src) {
                                let exported = name.chars().next().is_some_and(|c| c.is_ascii_uppercase());
                                let fqn = format!("{}::{name}", self.prefix);
                                self.out.symbols.push(build_symbol(
                                    name,
                                    fqn,
                                    SymKind::Const,
                                    spec,
                                    self.src,
                                    exported,
                                    false,
                                ));
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn extract_imports(&mut self, node: Node<'_>) {
        if node.kind() == "import_spec" {
            if let Some(path_node) = node.child_by_field_name("path") {
                let spec = node_text(path_node, self.src)
                    .trim()
                    .trim_matches('"')
                    .to_string();
                if !spec.is_empty() {
                    self.out.imports.push(ParsedImport {
                        specifier: spec,
                        symbols: Vec::new(),
                    });
                }
            }
            return;
        }
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            self.extract_imports(child);
        }
    }

    fn walk_calls(&mut self, node: Node<'_>, caller_idx: Option<usize>) {
        if node.kind() == "call_expression" {
            if let Some(func) = node.child_by_field_name("function") {
                if let Some(name) = last_call_ident(node_text(func, self.src)) {
                    push_unique_call(self.out.calls.as_mut(), self.seen_calls, caller_idx, name);
                }
            }
        }
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            self.walk_calls(child, caller_idx);
        }
    }
}

fn field_text(node: Node<'_>, field: &str, src: &[u8]) -> Option<String> {
    node.child_by_field_name(field)
        .map(|n| node_text(n, src).trim().to_string())
        .filter(|s| !s.is_empty())
}

fn extract_receiver_type(raw: &str) -> String {
    raw.trim()
        .trim_matches('(')
        .trim_matches(')')
        .split_whitespace()
        .last()
        .unwrap_or("")
        .trim_start_matches('*')
        .split('[')
        .next()
        .unwrap_or("")
        .to_string()
}
