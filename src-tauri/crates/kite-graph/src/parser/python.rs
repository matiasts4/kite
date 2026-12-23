//! Native Tree-Sitter extractor for Python source files.

use super::{
    build_symbol, is_test_path, last_call_ident, module_prefix_from_path, node_text,
    push_unique_call, LanguageKind, ParsedFile, ParsedImport, ParsedTypeRel, SymKind,
};
use crate::csr::EdgeKind;
use std::collections::HashSet;
use tree_sitter::{Node, Parser};

/// Parse a Python source file using `tree-sitter-python`.
pub fn parse(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    let mut parser = Parser::new();
    let mut result = ParsedFile {
        language: LanguageKind::Python,
        is_test_file: is_test_path(rel_path),
        symbols: Vec::new(),
        imports: Vec::new(),
        calls: Vec::new(),
        type_rels: Vec::new(),
    };
    if parser.set_language(&tree_sitter_python::LANGUAGE.into()).is_err() {
        return result;
    }
    let Some(tree) = parser.parse(bytes, None) else {
        return result;
    };
    let prefix = module_prefix_from_path(rel_path);
    let mut seen_calls = HashSet::new();
    let mut ctx = PyCtx {
        src: bytes,
        prefix: &prefix,
        out: &mut result,
        seen_calls: &mut seen_calls,
    };
    ctx.walk(tree.root_node(), None, None);
    result
}

struct PyCtx<'a> {
    src: &'a [u8],
    prefix: &'a str,
    out: &'a mut ParsedFile,
    seen_calls: &'a mut HashSet<(Option<usize>, String)>,
}

impl<'a> PyCtx<'a> {
    fn walk(&mut self, node: Node<'_>, owner_class: Option<&str>, caller_idx: Option<usize>) {
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            match child.kind() {
                "import_statement" => {
                    let raw = node_text(child, self.src)
                        .trim()
                        .trim_start_matches("import ")
                        .trim();
                    for part in raw.split(',') {
                        let spec = part.split(" as ").next().unwrap_or("").trim();
                        if !spec.is_empty() {
                            self.out.imports.push(ParsedImport {
                                specifier: spec.to_string(),
                                symbols: Vec::new(),
                            });
                        }
                    }
                }
                "import_from_statement" => {
                    let raw = node_text(child, self.src).trim();
                    if let Some(rest) = raw.strip_prefix("from ") {
                        if let Some((spec, syms)) = rest.split_once(" import ") {
                            let symbols = syms
                                .trim_matches('(')
                                .trim_matches(')')
                                .split(',')
                                .map(|s| s.split(" as ").next().unwrap_or("").trim())
                                .filter(|s| !s.is_empty() && *s != "*")
                                .map(ToOwned::to_owned)
                                .collect();
                            self.out.imports.push(ParsedImport {
                                specifier: spec.trim().to_string(),
                                symbols,
                            });
                        }
                    }
                }
                "function_definition" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let is_test = name.starts_with("test_");
                        if is_test {
                            self.out.is_test_file = true;
                        }
                        let kind = if is_test {
                            SymKind::Test
                        } else if owner_class.is_some() {
                            SymKind::Method
                        } else {
                            SymKind::Function
                        };
                        let fqn = match owner_class {
                            Some(cls) => format!("{cls}.{name}"),
                            None => format!("{}::{name}", self.prefix),
                        };
                        let exported = !name.starts_with('_');
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name, fqn, kind, child, self.src, exported, is_test,
                        ));
                        if let Some(body) = child.child_by_field_name("body") {
                            self.walk_calls(body, Some(idx));
                        }
                    }
                }
                "class_definition" => {
                    if let Some(name) = field_text(child, "name", self.src) {
                        let is_test = name.starts_with("Test");
                        if is_test {
                            self.out.is_test_file = true;
                        }
                        let fqn = format!("{}::{name}", self.prefix);
                        let exported = !name.starts_with('_');
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name.clone(),
                            fqn,
                            SymKind::Class,
                            child,
                            self.src,
                            exported,
                            is_test,
                        ));
                        if let Some(supers) = child.child_by_field_name("superclasses") {
                            let mut sc = supers.walk();
                            for base in supers.named_children(&mut sc) {
                                let base_name = node_text(base, self.src)
                                    .split('[')
                                    .next()
                                    .unwrap_or("")
                                    .trim();
                                if !base_name.is_empty() && base_name != "object" {
                                    self.out.type_rels.push(ParsedTypeRel {
                                        src_fqn_idx: idx,
                                        target_name: base_name.to_string(),
                                        kind: EdgeKind::Inherits,
                                    });
                                }
                            }
                        }
                        if let Some(body) = child.child_by_field_name("body") {
                            self.walk(body, Some(&name), Some(idx));
                        }
                    }
                }
                "decorated_definition" => {
                    self.walk(child, owner_class, caller_idx);
                }
                _ => self.walk_calls(child, caller_idx),
            }
        }
    }

    fn walk_calls(&mut self, node: Node<'_>, caller_idx: Option<usize>) {
        if node.kind() == "call" {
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
