//! Edge resolution, convention test linking, and safe workspace walking helpers.

use crate::csr::{EdgeKind, EdgeRecord};
use crate::parser::{LanguageKind, ParsedFile};
use crate::query::CodeGraph;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_FILE_BYTES: u64 = 1_048_576; // 1 MB
const MAX_CALL_FANOUT: usize = 6;
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".venv",
    "venv",
    "__pycache__",
    ".cargo",
    ".cache",
    ".kite",
    ".kite-space",
    ".codegraph",
    ".atl",
    ".turbo",
    ".idea",
    ".vscode",
    ".gradle",
    "Pods",
    "vendor",
    "coverage",
    "test-results",
    "bench-results",
    "releases",
    "out",
];

/// Returns `true` if `name` is a standard build/cache/VCS directory skipped during workspace scans.
pub fn should_skip_dir(name: &str) -> bool {
    SKIP_DIRS.contains(&name)
}

#[derive(Default)]
struct GitIgnoreRules {
    root_anchored: Vec<String>,
    any_name: Vec<String>,
    path_globs: Vec<String>,
    name_globs: Vec<String>,
}

impl GitIgnoreRules {
    fn load(root: &Path) -> Self {
        let mut rules = Self::default();
        let Ok(raw) = std::fs::read_to_string(root.join(".gitignore")) else {
            return rules;
        };
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
                continue;
            }
            let norm = trimmed.replace('\\', "/");
            let anchored = norm.starts_with('/');
            let pat = norm.trim_start_matches('/').trim_end_matches('/');
            if pat.is_empty() {
                continue;
            }
            if pat.contains('*') {
                if pat.contains('/') {
                    rules.path_globs.push(pat.to_string());
                } else {
                    rules.name_globs.push(pat.to_string());
                }
            } else if anchored || pat.contains('/') {
                rules.root_anchored.push(pat.to_string());
            } else {
                rules.any_name.push(pat.to_string());
            }
        }
        rules
    }

    fn matches(&self, rel: &str, name: &str) -> bool {
        if self.any_name.iter().any(|p| p == name) {
            return true;
        }
        if self.root_anchored.iter().any(|p| {
            rel == p || (rel.len() > p.len() && rel.starts_with(p.as_str()) && rel.as_bytes()[p.len()] == b'/')
        }) {
            return true;
        }
        if self.name_globs.iter().any(|p| wildcard_match(p, name)) {
            return true;
        }
        if self.path_globs.iter().any(|p| wildcard_match(p, rel)) {
            return true;
        }
        false
    }
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<u8> = pattern.bytes().collect();
    let t: Vec<u8> = text.bytes().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

impl CodeGraph {
    pub(crate) fn resolve_edges_for_file(
        &self,
        file_id: u32,
        parsed: &ParsedFile,
        out: &mut Vec<EdgeRecord>,
    ) {
        let Some(fsyms) = self.file_to_syms.get(&file_id) else {
            return;
        };
        let Some(&anchor_sym) = fsyms.first() else {
            return;
        };
        // Import edges
        for imp in &parsed.imports {
            let spec_stem = path_stem(&imp.specifier);
            if let Some(target_fids) = self.stem_to_files.get(&spec_stem) {
                for &tfid in target_fids {
                    if tfid == file_id || self.dead_files.contains(&tfid) {
                        continue;
                    }
                    if let Some(&target_sym) =
                        self.file_to_syms.get(&tfid).and_then(|v| v.first())
                    {
                        out.push(EdgeRecord {
                            src: anchor_sym,
                            dst: target_sym,
                            kind: EdgeKind::Imports,
                        });
                        if parsed.is_test_file {
                            out.push(EdgeRecord {
                                src: target_sym,
                                dst: anchor_sym,
                                kind: EdgeKind::Tests,
                            });
                        }
                    }
                }
            }
            for sym_name in &imp.symbols {
                if let Some(targets) = self.name_to_syms.get(sym_name) {
                    for &tsym in targets.iter().take(3) {
                        if self.symbols[tsym as usize].file_id.0 != file_id
                            && !self.dead_syms.contains(&tsym)
                        {
                            out.push(EdgeRecord {
                                src: anchor_sym,
                                dst: tsym,
                                kind: EdgeKind::Imports,
                            });
                            if parsed.is_test_file {
                                out.push(EdgeRecord {
                                    src: tsym,
                                    dst: anchor_sym,
                                    kind: EdgeKind::Tests,
                                });
                            }
                        }
                    }
                }
            }
        }
        // Call edges
        for call in &parsed.calls {
            let caller = call
                .caller_fqn_idx
                .and_then(|i| fsyms.get(i).copied())
                .unwrap_or(anchor_sym);
            let Some(targets) = self.name_to_syms.get(&call.callee_name) else {
                continue;
            };
            if targets.len() > MAX_CALL_FANOUT {
                for &tsym in targets {
                    if self.symbols[tsym as usize].file_id.0 == file_id
                        && tsym != caller
                        && !self.dead_syms.contains(&tsym)
                    {
                        out.push(EdgeRecord {
                            src: caller,
                            dst: tsym,
                            kind: EdgeKind::Calls,
                        });
                    }
                }
            } else {
                for &tsym in targets {
                    if tsym != caller && !self.dead_syms.contains(&tsym) {
                        out.push(EdgeRecord {
                            src: caller,
                            dst: tsym,
                            kind: EdgeKind::Calls,
                        });
                        if parsed.is_test_file && self.symbols[tsym as usize].file_id.0 != file_id {
                            out.push(EdgeRecord {
                                src: tsym,
                                dst: caller,
                                kind: EdgeKind::Tests,
                            });
                        }
                    }
                }
            }
        }
        // Type relationships
        for rel in &parsed.type_rels {
            let Some(&src_sym) = fsyms.get(rel.src_fqn_idx) else {
                continue;
            };
            if let Some(targets) = self.name_to_syms.get(&rel.target_name) {
                for &tsym in targets.iter().take(4) {
                    if tsym != src_sym
                        && !self.dead_syms.contains(&tsym)
                        && self.symbols[tsym as usize].kind.is_type_like()
                    {
                        out.push(EdgeRecord {
                            src: src_sym,
                            dst: tsym,
                            kind: rel.kind,
                        });
                    }
                }
            }
        }
    }

    pub(crate) fn add_convention_test_edges(&self, out: &mut Vec<EdgeRecord>) {
        for f in &self.files {
            if f.is_test_file {
                continue;
            }
            let rel = self.interner.get(f.rel_path_id);
            let stem = path_stem(rel);
            let Some(&src_sym) = self.file_to_syms.get(&f.file_id.0).and_then(|v| v.first()) else {
                continue;
            };
            for pat in test_stem_candidates(&stem) {
                if let Some(test_fids) = self.stem_to_files.get(&pat) {
                    for &tfid in test_fids {
                        if let Some(&test_sym) =
                            self.file_to_syms.get(&tfid).and_then(|v| v.first())
                        {
                            out.push(EdgeRecord {
                                src: src_sym,
                                dst: test_sym,
                                kind: EdgeKind::Tests,
                            });
                        }
                    }
                }
            }
        }
    }
}

pub(crate) fn test_stem_candidates(stem: &str) -> [String; 5] {
    [
        format!("{stem}_test"),
        format!("{stem}_tests"),
        format!("{stem}.test"),
        format!("{stem}.spec"),
        format!("test_{stem}"),
    ]
}

/// Collect all indexable source files under `root`, honoring `SKIP_DIRS`, `.gitignore`,
/// symlink workspace containment, and `MAX_FILE_BYTES`.
pub fn collect_workspace_files(root: &Path) -> Vec<(String, PathBuf, u64, u64)> {
    let rules = GitIgnoreRules::load(root);
    let mut out = Vec::new();
    walk_dir_with_rules(root, root, &rules, &mut out);
    out
}

pub(crate) fn walk_dir(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf, u64, u64)>) {
    let rules = GitIgnoreRules::load(root);
    walk_dir_with_rules(root, dir, &rules, out);
}

fn walk_dir_with_rules(
    root: &Path,
    dir: &Path,
    rules: &GitIgnoreRules,
    out: &mut Vec<(String, PathBuf, u64, u64)>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if file_type.is_symlink() {
            let Ok(target) = path.canonicalize() else {
                continue;
            };
            if !target.starts_with(root) || target.is_dir() {
                continue;
            }
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if file_type.is_dir() {
            if SKIP_DIRS.contains(&name_str.as_ref()) || rules.matches(&rel_str, name_str.as_ref()) {
                continue;
            }
            walk_dir_with_rules(root, &path, rules, out);
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        if LanguageKind::from_path(&rel_str).is_none() || rules.matches(&rel_str, name_str.as_ref()) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_FILE_BYTES {
            continue;
        }
        let (mtime_ns, size_bytes) = meta_mtime_size(&meta);
        out.push((rel_str, path, mtime_ns, size_bytes));
    }
}

pub(crate) fn meta_mtime_size(meta: &std::fs::Metadata) -> (u64, u64) {
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    (mtime_ns, meta.len())
}

pub(crate) fn is_binary_bytes(bytes: &[u8]) -> bool {
    let check_len = bytes.len().min(8192);
    bytes[..check_len].contains(&0)
}

pub(crate) fn path_stem(raw: &str) -> String {
    let norm = raw.replace('\\', "/");
    let file = norm.rsplit('/').next().unwrap_or(&norm);
    let file = file.rsplit("::").next().unwrap_or(file);
    file.rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(file)
        .to_ascii_lowercase()
}

pub(crate) fn hex_full(hash: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(64);
    for &b in hash {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

pub(crate) fn max_file_bytes() -> u64 {
    MAX_FILE_BYTES
}
