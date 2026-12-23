//! Native Tree-Sitter extractor for TypeScript, TSX, and JavaScript files.

use super::{
    build_symbol, is_test_path, last_call_ident, module_prefix_from_path, node_text,
    push_unique_call, LanguageKind, ParsedFile, ParsedImport, ParsedTypeRel, SymKind,
};
use crate::csr::EdgeKind;
use std::collections::HashSet;
use tree_sitter::{Language, Node, Parser};

pub fn parse_ts(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    parse_with_lang(
        rel_path,
        bytes,
        LanguageKind::TypeScript,
        tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
    )
}

pub fn parse_tsx(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    parse_with_lang(
        rel_path,
        bytes,
        LanguageKind::Tsx,
        tree_sitter_typescript::LANGUAGE_TSX.into(),
    )
}

pub fn parse_js(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    parse_with_lang(
        rel_path,
        bytes,
        LanguageKind::JavaScript,
        tree_sitter_javascript::LANGUAGE.into(),
    )
}

fn parse_with_lang(rel_path: &str, bytes: &[u8], kind: LanguageKind, lang: Language) -> ParsedFile {
    let mut parser = Parser::new();
    let mut result = ParsedFile {
        language: kind,
        is_test_file: is_test_path(rel_path),
        symbols: Vec::new(),
        imports: Vec::new(),
        calls: Vec::new(),
        type_rels: Vec::new(),
    };
    if parser.set_language(&lang).is_err() {
        return result;
    }
    let Some(tree) = parser.parse(bytes, None) else {
        return result;
    };
    let prefix = module_prefix_from_path(rel_path);
    let mut seen_calls = HashSet::new();
    let mut ctx = TsCtx {
        src: bytes,
        prefix: &prefix,
        out: &mut result,
        seen_calls: &mut seen_calls,
    };
    ctx.walk(tree.root_node(), None, None, false);
    result
}

struct TsCtx<'a> {
    src: &'a [u8],
    prefix: &'a str,
    out: &'a mut ParsedFile,
    seen_calls: &'a mut HashSet<(Option<usize>, String)>,
}

impl<'a> TsCtx<'a> {
    fn walk(
        &mut self,
        node: Node<'_>,
        owner_class: Option<&str>,
        caller_idx: Option<usize>,
        exported: bool,
    ) {
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            match child.kind() {
                "export_statement" => {
                    if let Some(src_node) = child.child_by_field_name("source") {
                        let spec = strip_quotes(node_text(src_node, self.src));
                        if !spec.is_empty() {
                            self.out.imports.push(ParsedImport {
                                specifier: spec,
                                symbols: Vec::new(),
                            });
                        }
                    }
                    self.walk(child, owner_class, caller_idx, true);
                }
                "import_statement" => {
                    self.extract_import(child);
                }
                "function_declaration" | "generator_function_declaration" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let fqn = format!("{}::{name}", self.prefix);
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name,
                            fqn,
                            SymKind::Function,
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
                "lexical_declaration" | "variable_declaration" => {
                    self.extract_var_decls(child, exported, caller_idx);
                }
                "class_declaration" | "abstract_class_declaration" => {
                    self.extract_class(child, exported);
                }
                "method_definition" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let fqn = match owner_class {
                            Some(cls) => format!("{cls}::{name}"),
                            None => format!("{}::{name}", self.prefix),
                        };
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
                "interface_declaration" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let fqn = format!("{}::{name}", self.prefix);
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name,
                            fqn,
                            SymKind::Interface,
                            child,
                            self.src,
                            exported,
                            false,
                        ));
                        self.extract_heritage(child, idx);
                    }
                }
                "type_alias_declaration" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let fqn = format!("{}::{name}", self.prefix);
                        self.out.symbols.push(build_symbol(
                            name,
                            fqn,
                            SymKind::TypeAlias,
                            child,
                            self.src,
                            exported,
                            false,
                        ));
                    }
                }
                "enum_declaration" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let fqn = format!("{}::{name}", self.prefix);
                        self.out.symbols.push(build_symbol(
                            name,
                            fqn,
                            SymKind::Enum,
                            child,
                            self.src,
                            exported,
                            false,
                        ));
                    }
                }
                "expression_statement" => {
                    self.extract_test_call_or_walk(child, caller_idx);
                }
                _ => self.walk_calls(child, caller_idx),
            }
        }
    }

    fn extract_var_decls(&mut self, node: Node<'_>, exported: bool, caller_idx: Option<usize>) {
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            if child.kind() != "variable_declarator" {
                continue;
            }
            let Some(name) = field_text(child, "name", self.src) else {
                continue;
            };
            let Some(value) = child.child_by_field_name("value") else {
                continue;
            };
            let is_fn = matches!(
                value.kind(),
                "arrow_function" | "function_expression" | "function"
            );
            if is_fn {
                let fqn = format!("{}::{name}", self.prefix);
                let idx = self.out.symbols.len();
                self.out.symbols.push(build_symbol(
                    name,
                    fqn,
                    SymKind::Function,
                    child,
                    self.src,
                    exported,
                    false,
                ));
                self.walk_calls(value, Some(idx));
            } else if exported {
                let fqn = format!("{}::{name}", self.prefix);
                self.out.symbols.push(build_symbol(
                    name,
                    fqn,
                    SymKind::Const,
                    child,
                    self.src,
                    true,
                    false,
                ));
                self.walk_calls(value, caller_idx);
            } else {
                self.walk_calls(value, caller_idx);
            }
        }
    }

    fn extract_class(&mut self, node: Node<'_>, exported: bool) {
        let Some(name) = field_text(node, "name", self.src) else {
            return;
        };
        let fqn = format!("{}::{name}", self.prefix);
        let idx = self.out.symbols.len();
        self.out.symbols.push(build_symbol(
            name.clone(),
            fqn,
            SymKind::Class,
            node,
            self.src,
            exported,
            false,
        ));
        self.extract_heritage(node, idx);
        if let Some(body) = node.child_by_field_name("body") {
            self.walk(body, Some(&name), Some(idx), exported);
        }
    }

    fn extract_heritage(&mut self, node: Node<'_>, src_idx: usize) {
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            if child.kind() == "class_heritage" || child.kind() == "extends_type_clause" {
                let mut hc = child.walk();
                for clause in child.children(&mut hc) {
                    let edge_kind = match clause.kind() {
                        "extends_clause" => EdgeKind::Inherits,
                        "implements_clause" => EdgeKind::Implements,
                        _ if child.kind() == "extends_type_clause" => EdgeKind::Inherits,
                        _ => continue,
                    };
                    let raw = node_text(clause, self.src);
                    let cleaned = raw
                        .trim_start_matches("extends")
                        .trim_start_matches("implements")
                        .trim();
                    for part in cleaned.split(',') {
                        let ty = part.split('<').next().unwrap_or(part).trim();
                        if !ty.is_empty() && ty.chars().next().is_some_and(|c| c.is_ascii_alphabetic()) {
                            self.out.type_rels.push(ParsedTypeRel {
                                src_fqn_idx: src_idx,
                                target_name: ty.to_string(),
                                kind: edge_kind,
                            });
                        }
                    }
                }
            }
        }
    }

    fn extract_import(&mut self, node: Node<'_>) {
        let Some(src_node) = node.child_by_field_name("source") else {
            return;
        };
        let specifier = strip_quotes(node_text(src_node, self.src));
        if specifier.is_empty() {
            return;
        }
        let mut symbols = Vec::new();
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            if child.kind() == "import_clause" {
                collect_import_idents(child, self.src, &mut symbols);
            }
        }
        self.out.imports.push(ParsedImport { specifier, symbols });
    }

    fn extract_test_call_or_walk(&mut self, stmt: Node<'_>, caller_idx: Option<usize>) {
        let mut cursor = stmt.walk();
        for child in stmt.children(&mut cursor) {
            if child.kind() == "call_expression" {
                if let Some(func) = child.child_by_field_name("function") {
                    let fn_name = node_text(func, self.src).trim();
                    if matches!(fn_name, "describe" | "it" | "test") {
                        self.out.is_test_file = true;
                        let test_label = child
                            .child_by_field_name("arguments")
                            .and_then(|args| args.named_child(0))
                            .map(|n| strip_quotes(node_text(n, self.src)))
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| fn_name.to_string());
                        let fqn = format!("{}::{test_label}", self.prefix);
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            test_label,
                            fqn,
                            SymKind::Test,
                            child,
                            self.src,
                            false,
                            true,
                        ));
                        self.walk_calls(child, Some(idx));
                        continue;
                    }
                }
            }
            self.walk_calls(child, caller_idx);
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

fn collect_import_idents(node: Node<'_>, src: &[u8], out: &mut Vec<String>) {
    if node.kind() == "identifier" || node.kind() == "type_identifier" {
        let name = node_text(node, src).trim();
        if !name.is_empty() && !out.iter().any(|s| s == name) {
            out.push(name.to_string());
        }
        return;
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.kind() == "import_specifier" {
            if let Some(orig) = child.child_by_field_name("name") {
                let name = node_text(orig, src).trim();
                if !name.is_empty() && !out.iter().any(|s| s == name) {
                    out.push(name.to_string());
                }
            }
        } else {
            collect_import_idents(child, src, out);
        }
    }
}

fn field_text(node: Node<'_>, field: &str, src: &[u8]) -> Option<String> {
    node.child_by_field_name(field)
        .map(|n| node_text(n, src).trim().to_string())
        .filter(|s| !s.is_empty())
}

fn strip_quotes(s: &str) -> String {
    s.trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim_matches('`')
        .to_string()
}
