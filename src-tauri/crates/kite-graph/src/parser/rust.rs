//! Native Tree-Sitter extractor for Rust source files.

use super::{
    build_symbol, is_test_path, last_call_ident, module_prefix_from_path, node_text,
    push_unique_call, LanguageKind, ParsedCall, ParsedFile, ParsedImport, ParsedTypeRel, SymKind,
};
use crate::csr::EdgeKind;
use std::collections::HashSet;
use tree_sitter::{Node, Parser};

/// Parse a Rust source file using `tree-sitter-rust`.
pub fn parse(rel_path: &str, bytes: &[u8]) -> ParsedFile {
    let mut parser = Parser::new();
    let mut result = ParsedFile {
        language: LanguageKind::Rust,
        is_test_file: is_test_path(rel_path),
        symbols: Vec::new(),
        imports: Vec::new(),
        calls: Vec::new(),
        type_rels: Vec::new(),
    };
    if parser.set_language(&tree_sitter_rust::LANGUAGE.into()).is_err() {
        return result;
    }
    let Some(tree) = parser.parse(bytes, None) else {
        return result;
    };
    let prefix = module_prefix_from_path(rel_path);
    let mut seen_calls = HashSet::new();
    let mut ctx = RustCtx {
        src: bytes,
        prefix: &prefix,
        out: &mut result,
        seen_calls: &mut seen_calls,
    };
    ctx.walk(tree.root_node(), None, None, false);
    result
}

struct RustCtx<'a> {
    src: &'a [u8],
    prefix: &'a str,
    out: &'a mut ParsedFile,
    seen_calls: &'a mut HashSet<(Option<usize>, String)>,
}

impl<'a> RustCtx<'a> {
    fn walk(
        &mut self,
        node: Node<'_>,
        owner_type: Option<&str>,
        caller_idx: Option<usize>,
        in_test_mod: bool,
    ) {
        let mut prev_attr_is_test = false;
        let mut prev_attr_is_cfg_test = false;
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            let kind = child.kind();
            if kind == "attribute_item" {
                let txt = node_text(child, self.src);
                if txt.contains("test]") || txt.contains("::test") {
                    prev_attr_is_test = true;
                }
                if txt.contains("cfg(test)") {
                    prev_attr_is_cfg_test = true;
                }
                continue;
            }
            let is_test_item = prev_attr_is_test || prev_attr_is_cfg_test;
            match kind {
                "use_declaration" => {
                    self.extract_use(child);
                }
                "function_item" => {
                    let is_pub = has_visibility_pub(child, self.src);
                    let name = child_ident(child, "name", self.src);
                    if let Some(name) = name {
                        let fqn = match owner_type {
                            Some(ty) => format!("{ty}::{name}"),
                            None => format!("{}::{name}", self.prefix),
                        };
                        let is_test = prev_attr_is_test || (in_test_mod && name.starts_with("test_"));
                        if is_test {
                            self.out.is_test_file = true;
                        }
                        let sym_kind = if is_test {
                            SymKind::Test
                        } else if owner_type.is_some() {
                            SymKind::Method
                        } else {
                            SymKind::Function
                        };
                        let idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name, fqn, sym_kind, child, self.src, is_pub, is_test,
                        ));
                        if let Some(body) = child.child_by_field_name("body") {
                            self.walk_calls(body, Some(idx));
                        }
                    }
                }
                "struct_item" | "enum_item" | "trait_item" | "type_item" | "const_item"
                | "static_item" | "mod_item" => {
                    let is_pub = has_visibility_pub(child, self.src);
                    let sym_kind = match kind {
                        "struct_item" => SymKind::Struct,
                        "enum_item" => SymKind::Enum,
                        "trait_item" => SymKind::Trait,
                        "type_item" => SymKind::TypeAlias,
                        "const_item" | "static_item" => SymKind::Const,
                        _ => SymKind::Module,
                    };
                    if let Some(name) = child_ident(child, "name", self.src) {
                        let fqn = format!("{}::{name}", self.prefix);
                        let sym_idx = self.out.symbols.len();
                        self.out.symbols.push(build_symbol(
                            name.clone(),
                            fqn,
                            sym_kind,
                            child,
                            self.src,
                            is_pub,
                            prev_attr_is_cfg_test && kind == "mod_item",
                        ));
                        if kind == "mod_item" {
                            if let Some(body) = child.child_by_field_name("body") {
                                let test_mod = in_test_mod || prev_attr_is_cfg_test || name == "tests";
                                if test_mod {
                                    self.out.is_test_file = true;
                                }
                                self.walk(body, None, Some(sym_idx), test_mod);
                            }
                        } else if kind == "trait_item" {
                            if let Some(body) = child.child_by_field_name("body") {
                                self.walk(body, Some(&name), Some(sym_idx), in_test_mod);
                            }
                        }
                    }
                }
                "impl_item" => {
                    let type_name = child
                        .child_by_field_name("type")
                        .map(|n| clean_type_name(node_text(n, self.src)));
                    let trait_name = child
                        .child_by_field_name("trait")
                        .map(|n| clean_type_name(node_text(n, self.src)));
                    if let (Some(ty), Some(tr)) = (&type_name, &trait_name) {
                        if let Some(src_idx) = self.find_symbol_idx_by_name(ty) {
                            self.out.type_rels.push(ParsedTypeRel {
                                src_fqn_idx: src_idx,
                                target_name: tr.clone(),
                                kind: EdgeKind::Implements,
                            });
                        } else {
                            let fqn = format!("{}::{ty}", self.prefix);
                            let idx = self.out.symbols.len();
                            self.out.symbols.push(build_symbol(
                                ty.clone(),
                                fqn,
                                SymKind::Struct,
                                child,
                                self.src,
                                false,
                                in_test_mod,
                            ));
                            self.out.type_rels.push(ParsedTypeRel {
                                src_fqn_idx: idx,
                                target_name: tr.clone(),
                                kind: EdgeKind::Implements,
                            });
                        }
                    }
                    if let Some(body) = child.child_by_field_name("body") {
                        self.walk(body, type_name.as_deref(), caller_idx, in_test_mod);
                    }
                }
                _ => {
                    if is_test_item && kind == "mod_item" {
                        self.out.is_test_file = true;
                    }
                    self.walk_calls(child, caller_idx);
                }
            }
            if kind != "attribute_item" && kind != "line_comment" && kind != "block_comment" {
                prev_attr_is_test = false;
                prev_attr_is_cfg_test = false;
            }
        }
    }

    fn walk_calls(&mut self, node: Node<'_>, caller_idx: Option<usize>) {
        if node.kind() == "call_expression" {
            if let Some(func) = node.child_by_field_name("function") {
                if let Some(name) = last_call_ident(node_text(func, self.src)) {
                    push_unique_call(self.out.calls.as_mut(), self.seen_calls, caller_idx, name);
                }
            }
        } else if node.kind() == "macro_invocation" {
            if let Some(mac) = node.child_by_field_name("macro") {
                let raw = node_text(mac, self.src);
                if matches!(raw, "assert_eq" | "assert_ne" | "assert" | "format" | "vec" | "println" | "eprintln") {
                    return;
                }
            }
        }
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            self.walk_calls(child, caller_idx);
        }
    }

    fn extract_use(&mut self, node: Node<'_>) {
        let raw = node_text(node, self.src)
            .trim()
            .trim_start_matches("pub ")
            .trim_start_matches("pub(crate) ")
            .trim_start_matches("use ")
            .trim_end_matches(';')
            .trim();
        if raw.is_empty() {
            return;
        }
        let (spec, symbols) = if let Some((base, rest)) = raw.split_once("::{") {
            let inner = rest.trim_end_matches('}');
            let syms = inner
                .split(',')
                .map(|s| s.trim().split(" as ").next().unwrap_or("").trim())
                .filter(|s| !s.is_empty() && *s != "*" && *s != "self")
                .map(ToOwned::to_owned)
                .collect();
            (base.trim().to_string(), syms)
        } else {
            let last = raw.rsplit("::").next().unwrap_or(raw).trim();
            let sym = last.split(" as ").next().unwrap_or(last).trim();
            let syms = if sym.is_empty() || sym == "*" || sym == "self" {
                Vec::new()
            } else {
                vec![sym.to_string()]
            };
            (raw.to_string(), syms)
        };
        self.out.imports.push(ParsedImport {
            specifier: spec,
            symbols,
        });
    }

    fn find_symbol_idx_by_name(&self, name: &str) -> Option<usize> {
        self.out.symbols.iter().position(|s| s.name == name)
    }
}

fn has_visibility_pub(node: Node<'_>, src: &[u8]) -> bool {
    let mut cursor = node.walk();
    let found = node
        .children(&mut cursor)
        .any(|c| c.kind() == "visibility_modifier" && node_text(c, src).starts_with("pub"));
    found
}

fn child_ident(node: Node<'_>, field: &str, src: &[u8]) -> Option<String> {
    node.child_by_field_name(field)
        .map(|n| node_text(n, src).trim().to_string())
        .filter(|s| !s.is_empty())
}

fn clean_type_name(raw: &str) -> String {
    let base = raw.split('<').next().unwrap_or(raw).trim();
    base.rsplit("::").next().unwrap_or(base).trim().to_string()
}

#[allow(dead_code)]
fn _keep_type_used(_: ParsedCall) {}
