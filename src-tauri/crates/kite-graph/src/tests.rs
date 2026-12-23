//! Comprehensive unit and integration tests for `kite-graph`.

use crate::csr::{CsrGraph, EdgeKind, EdgeRecord};
use crate::index::split_identifier_tokens;
use crate::intern::StringInterner;
use crate::parser::{parse_source, LanguageKind, SymKind};
use crate::persist::{default_graph_cache_path, read_snapshot};
use crate::query::CodeGraph;
use std::fs;
use tempfile::TempDir;

#[test]
fn interner_dedup_and_binary_roundtrip() {
    let mut interner = StringInterner::new();
    let a = interner.intern("hello");
    let b = interner.intern("world");
    let a2 = interner.intern("hello");
    assert_eq!(a, a2);
    assert_ne!(a, b);
    assert_eq!(interner.len(), 2);
    assert_eq!(interner.get(a), "hello");
    assert_eq!(interner.get(b), "world");

    let mut buf = Vec::new();
    interner.write_binary(&mut buf);
    let mut pos = 0;
    let decoded = StringInterner::read_binary(&buf, &mut pos).expect("decode interner");
    assert_eq!(pos, buf.len());
    assert_eq!(decoded.len(), 2);
    assert_eq!(decoded.get(a), "hello");
    assert_eq!(decoded.get(b), "world");
}

#[test]
fn csr_forward_reverse_and_dedup() {
    let edges = vec![
        EdgeRecord {
            src: 0,
            dst: 1,
            kind: EdgeKind::Calls,
        },
        EdgeRecord {
            src: 0,
            dst: 1,
            kind: EdgeKind::Calls,
        }, // duplicate
        EdgeRecord {
            src: 0,
            dst: 2,
            kind: EdgeKind::Imports,
        },
        EdgeRecord {
            src: 1,
            dst: 2,
            kind: EdgeKind::Implements,
        },
    ];
    let csr = CsrGraph::build(4, &edges);
    assert_eq!(csr.edge_count(), 3);
    assert_eq!(csr.out_edges(0).count(), 2);
    assert_eq!(csr.in_edges(2).count(), 2);
    assert_eq!(csr.in_edges(0).count(), 0);
}

#[test]
fn token_splitter_handles_mixed_cases() {
    assert_eq!(
        split_identifier_tokens("parseHttpResponse_v2::XMLParser"),
        vec!["parse", "http", "response", "v2", "xml", "parser"]
    );
    assert_eq!(
        split_identifier_tokens("src/auth/token-service.ts"),
        vec!["src", "auth", "token", "service", "ts"]
    );
}

#[test]
fn parse_rust_symbols_imports_calls_traits_and_tests() {
    let src = br#"
use crate::store::Database;

pub trait Repository {
    fn save(&self);
}

pub struct UserRepo;

impl Repository for UserRepo {
    fn save(&self) {
        persist_record();
    }
}

pub fn persist_record() {}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_save_user() {
        persist_record();
    }
}
"#;
    let parsed = parse_source("src/user_repo.rs", src);
    assert_eq!(parsed.language, LanguageKind::Rust);
    assert!(parsed.is_test_file);
    assert!(parsed.symbols.iter().any(|s| s.name == "Repository" && s.kind == SymKind::Trait));
    assert!(parsed.symbols.iter().any(|s| s.name == "UserRepo" && s.kind == SymKind::Struct));
    assert!(parsed.symbols.iter().any(|s| s.fqn == "UserRepo::save" && s.kind == SymKind::Method));
    assert!(parsed.symbols.iter().any(|s| s.name == "test_save_user" && s.is_test));
    assert!(parsed.imports.iter().any(|i| i.symbols.iter().any(|s| s == "Database")));
    assert!(parsed.calls.iter().any(|c| c.callee_name == "persist_record"));
    assert!(parsed
        .type_rels
        .iter()
        .any(|r| r.target_name == "Repository" && r.kind == EdgeKind::Implements));
}

#[test]
fn parse_typescript_tsx_and_javascript() {
    let ts_src = br#"
import { BaseService } from './base';

export interface Runnable {
    run(): void;
}

export class WorkerService extends BaseService implements Runnable {
    run() {
        executeJob();
    }
}

export const executeJob = () => {
    return 42;
};

describe('WorkerService', () => {
    it('runs jobs', () => {
        executeJob();
    });
});
"#;
    let parsed = parse_source("src/worker.ts", ts_src);
    assert_eq!(parsed.language, LanguageKind::TypeScript);
    assert!(parsed.is_test_file);
    assert!(parsed.symbols.iter().any(|s| s.name == "Runnable" && s.kind == SymKind::Interface));
    assert!(parsed.symbols.iter().any(|s| s.name == "WorkerService" && s.kind == SymKind::Class));
    assert!(parsed.symbols.iter().any(|s| s.name == "executeJob" && s.kind == SymKind::Function));
    assert!(parsed.symbols.iter().any(|s| s.is_test));
    assert!(parsed.type_rels.iter().any(|r| r.target_name == "BaseService" && r.kind == EdgeKind::Inherits));
    assert!(parsed.type_rels.iter().any(|r| r.target_name == "Runnable" && r.kind == EdgeKind::Implements));

    let tsx_src = br#"export function Panel() { return <div />; }"#;
    let tsx = parse_source("src/Panel.tsx", tsx_src);
    assert_eq!(tsx.language, LanguageKind::Tsx);
    assert!(tsx.symbols.iter().any(|s| s.name == "Panel"));

    let js_src = br#"export function formatBytes(n) { return String(n); }"#;
    let js = parse_source("src/fmt.js", js_src);
    assert_eq!(js.language, LanguageKind::JavaScript);
    assert!(js.symbols.iter().any(|s| s.name == "formatBytes"));
}

#[test]
fn parse_python_and_go() {
    let py_src = br#"
from auth import verify_token

class BaseHandler:
    pass

class AuthHandler(BaseHandler):
    def handle(self):
        verify_token()

def test_auth_handler():
    AuthHandler().handle()
"#;
    let py = parse_source("app/handler.py", py_src);
    assert_eq!(py.language, LanguageKind::Python);
    assert!(py.is_test_file);
    assert!(py.symbols.iter().any(|s| s.name == "AuthHandler" && s.kind == SymKind::Class));
    assert!(py.symbols.iter().any(|s| s.fqn == "AuthHandler.handle" && s.kind == SymKind::Method));
    assert!(py.symbols.iter().any(|s| s.name == "test_auth_handler" && s.is_test));
    assert!(py.type_rels.iter().any(|r| r.target_name == "BaseHandler" && r.kind == EdgeKind::Inherits));
    assert!(py.calls.iter().any(|c| c.callee_name == "verify_token"));

    let go_src = br#"
package server

import "fmt"

type Server struct{}

func (s *Server) Start() {
    fmt.Println("hi")
    runLoop()
}

func runLoop() {}

func TestServerStart(t *testing.T) {
    runLoop()
}
"#;
    let go = parse_source("server/server.go", go_src);
    assert_eq!(go.language, LanguageKind::Go);
    assert!(go.is_test_file);
    assert!(go.symbols.iter().any(|s| s.name == "Server" && s.kind == SymKind::Struct));
    assert!(go.symbols.iter().any(|s| s.fqn == "Server::Start" && s.kind == SymKind::Method));
    assert!(go.symbols.iter().any(|s| s.name == "TestServerStart" && s.is_test));
    assert!(go.calls.iter().any(|c| c.callee_name == "runLoop"));
}

#[test]
fn parse_fallback_secondary_formats() {
    let java = parse_source(
        "src/App.java",
        b"import java.util.List;\npublic class BillingService {\n  public void charge() {}\n}\n",
    );
    assert_eq!(java.language, LanguageKind::Fallback);
    assert!(java.symbols.iter().any(|s| s.name == "BillingService"));
    assert_eq!(java.imports.len(), 1);

    let sql = parse_source("db/schema.sql", b"CREATE TABLE users (id INT);\n");
    assert!(sql.symbols.iter().any(|s| s.name == "users"));

    let md = parse_source("README.md", b"# Kite Graph\n## Architecture\n");
    assert!(md.symbols.iter().any(|s| s.name == "Kite Graph"));
    assert!(md.symbols.iter().any(|s| s.name == "Architecture"));

    let toml = parse_source("Cargo.toml", b"[package]\nname = \"demo\"\n");
    assert!(toml.symbols.iter().any(|s| s.name == "package"));

    let css = parse_source("src/app.css", b".panel-card {\n  display: flex;\n}\n");
    assert!(css.symbols.iter().any(|s| s.name == ".panel-card"));
}

#[test]
fn workspace_search_impact_affected_tests_and_explore() {
    let tmp = TempDir::new().expect("tempdir");
    let root = tmp.path();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(
        root.join("src/token_utils.ts"),
        "export function validateTokenSignature(tok: string): boolean {\n  return tok.length > 0;\n}\n",
    )
    .unwrap();
    fs::write(
        root.join("src/auth_service.ts"),
        "import { validateTokenSignature } from './token_utils';\nexport function authenticateRequest(tok: string) {\n  return validateTokenSignature(tok);\n}\n",
    )
    .unwrap();
    fs::write(
        root.join("src/auth_service.test.ts"),
        "import { authenticateRequest } from './auth_service';\ntest('authenticates', () => {\n  authenticateRequest('abc');\n});\n",
    )
    .unwrap();

    let graph = CodeGraph::build_workspace(root).expect("build workspace");
    let stats = graph.stats();
    assert_eq!(stats.files, 3);
    assert!(stats.symbols >= 3);
    assert!(stats.edges >= 2);

    // Ranked camelCase/snake_case search
    let hits = graph.search_symbols("validate token", 5);
    assert!(!hits.is_empty());
    assert_eq!(hits[0].name, "validateTokenSignature");

    // Blast radius impact
    let impact = graph.impact("validateTokenSignature", 3, 20);
    assert!(impact.iter().any(|n| n.fqn.contains("authenticateRequest")));

    // Affected tests transitive resolution
    let affected = graph.affected_tests(&["src/token_utils.ts".to_string()], 10);
    assert!(affected.iter().any(|t| t.rel_path == "src/auth_service.test.ts"));

    // Explore returns symbols + neighbors + call paths
    let explore = graph.explore("authenticateRequest", 5);
    assert!(!explore.symbols.is_empty());
    assert!(!explore.neighbors.is_empty());
    assert!(!explore.paths.is_empty());
}

#[test]
fn snapshot_persistence_rehydration_corruption_and_incremental_update() {
    let tmp = TempDir::new().expect("tempdir");
    let root = tmp.path().join("repo");
    let cache_dir = tmp.path().join("cache");
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/a.rs"), "pub fn alpha_one() -> i32 { 1 }\n").unwrap();
    fs::write(root.join("src/b.rs"), "pub fn beta_two() -> i32 { 2 }\n").unwrap();
    fs::write(root.join("src/c.rs"), "pub fn gamma_three() -> i32 { 3 }\n").unwrap();

    let snap_path = cache_dir.join("test.kgraph");

    // Cold build + save
    let (mut g1, s1) = CodeGraph::open_or_build(&root, &snap_path).expect("cold build");
    assert!(s1.snapshot_rebuilt);
    assert!(!s1.loaded_from_snapshot);
    assert!(snap_path.exists());
    assert!(g1.stats().last_disk_bytes > 0);

    // Warm reload (nothing changed)
    let (_g2, s2) = CodeGraph::open_or_build(&root, &snap_path).expect("warm reload");
    assert!(s2.loaded_from_snapshot);
    assert_eq!(s2.reparsed_files, 0);
    assert_eq!(s2.added_files, 0);
    assert_eq!(s2.removed_files, 0);

    // Modify exactly 1 file on disk (change size + mtime)
    std::thread::sleep(std::time::Duration::from_millis(20));
    fs::write(
        root.join("src/b.rs"),
        "pub fn beta_two() -> i32 { 2 }\npub fn beta_updated_fn() -> i32 { 99 }\n",
    )
    .unwrap();
    let (g3, s3) = CodeGraph::open_or_build(&root, &snap_path).expect("reconcile");
    assert!(s3.loaded_from_snapshot);
    assert_eq!(s3.reparsed_files, 1);
    assert!(!g3.search_symbols("beta_updated_fn", 5).is_empty());

    // Direct incremental update_file: unchanged -> Ok(false), changed -> Ok(true)
    assert!(!g1.update_file(&root, "src/a.rs").expect("unchanged"));
    fs::write(root.join("src/a.rs"), "pub fn alpha_renamed() -> i32 { 10 }\n").unwrap();
    assert!(g1.update_file(&root, "src/a.rs").expect("changed"));
    assert!(
        !g1.search_symbols("alpha_one", 5)
            .iter()
            .any(|h| h.name == "alpha_one")
    );
    assert!(
        g1.search_symbols("alpha_renamed", 5)
            .iter()
            .any(|h| h.name == "alpha_renamed")
    );
    assert_eq!(g1.stats().incremental_updates, 1);

    // Remove file tombstones symbols
    assert!(g1.remove_file("src/c.rs"));
    assert!(g1.search_symbols("gamma_three", 5).is_empty());

    // Corrupt snapshot checksum -> automatic clean rebuild
    let mut bytes = fs::read(&snap_path).unwrap();
    if let Some(last) = bytes.last_mut() {
        *last ^= 0xFF;
    }
    fs::write(&snap_path, &bytes).unwrap();
    assert!(read_snapshot(&snap_path).is_err());

    let (g4, s4) = CodeGraph::open_or_build(&root, &snap_path).expect("recover corrupt");
    assert!(s4.snapshot_rebuilt);
    assert!(!s4.loaded_from_snapshot);
    assert!(!g4.search_symbols("alpha_renamed", 5).is_empty());
}

#[test]
fn default_cache_path_respects_env_override() {
    let tmp = TempDir::new().expect("tempdir");
    let prev = std::env::var("KITE_GRAPH_CACHE_DIR").ok();
    std::env::set_var("KITE_GRAPH_CACHE_DIR", tmp.path());
    let p = default_graph_cache_path(tmp.path());
    match prev {
        Some(v) => std::env::set_var("KITE_GRAPH_CACHE_DIR", v),
        None => std::env::remove_var("KITE_GRAPH_CACHE_DIR"),
    }
    assert!(p.starts_with(tmp.path()));
    assert_eq!(p.extension().and_then(|e| e.to_str()), Some("kgraph"));
}

#[test]
fn workspace_walk_respects_gitignore_and_skip_dirs() {
    let tmp = TempDir::new().expect("tempdir");
    let root = tmp.path();
    fs::write(root.join(".gitignore"), "feed/\n*-clipboard/\n/scratch/\n").unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join("feed/studio")).unwrap();
    fs::create_dir_all(root.join("temp-clipboard")).unwrap();
    fs::create_dir_all(root.join("scratch")).unwrap();
    fs::create_dir_all(root.join(".kite/cache")).unwrap();
    fs::create_dir_all(root.join(".codegraph")).unwrap();

    fs::write(root.join("src/live.rs"), "pub fn live_fn() -> u32 { 1 }\n").unwrap();
    fs::write(root.join("feed/studio/gen.ts"), "export function ignoredFeed() {}\n").unwrap();
    fs::write(root.join("temp-clipboard/clip.ts"), "export function ignoredClip() {}\n").unwrap();
    fs::write(root.join("scratch/tmp.rs"), "pub fn ignored_scratch() {}\n").unwrap();
    fs::write(root.join(".kite/cache/cached.rs"), "pub fn ignored_kite() {}\n").unwrap();
    fs::write(root.join(".codegraph/index.json"), "{\"ignored\": true}\n").unwrap();

    let graph = CodeGraph::build_workspace(root).expect("build");
    assert_eq!(graph.stats().files, 1);
    assert!(!graph.search_symbols("live_fn", 5).is_empty());
    assert!(graph.search_symbols("ignoredFeed", 5).is_empty());
    assert!(graph.search_symbols("ignoredClip", 5).is_empty());
    assert!(graph.search_symbols("ignored_scratch", 5).is_empty());
    assert!(graph.search_symbols("ignored_kite", 5).is_empty());
}

#[test]
#[ignore = "manual release benchmark against host repository"]
fn bench_full_repo_incremental_update() {
    let repo_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..");
    let snap_dir = TempDir::new().expect("tempdir");
    let snap_path = snap_dir.path().join("kite-bench.kgraph");

    let t_build = std::time::Instant::now();
    let (mut g, build_stats) = CodeGraph::open_or_build(&repo_root, &snap_path).expect("build");
    let cold_build_ms = t_build.elapsed().as_secs_f64() * 1000.0;
    let stats = g.stats();

    // Reboot rehydrate N=7 (loading .kgraph + full workspace stat reconcile)
    let mut rehydrate_runs = Vec::new();
    for _ in 0..7 {
        let t0 = std::time::Instant::now();
        let (_g2, s2) = CodeGraph::open_or_build(&repo_root, &snap_path).expect("rehydrate");
        assert!(s2.loaded_from_snapshot);
        assert_eq!(s2.reparsed_files, 0);
        rehydrate_runs.push(t0.elapsed().as_secs_f64() * 1000.0);
    }

    // Measure single-file incremental update on the FULL loaded graph without mutating repo:
    // stage copies of a real Rust module in a temp shadow root with alternating 1-line edits.
    let target_rel = "src-tauri/crates/kite-ctx/src/graph_pool.rs";
    let orig_src = fs::read_to_string(repo_root.join(target_rel)).expect("read target");
    let shadow = TempDir::new().expect("shadow");
    let shadow_file = shadow.path().join(target_rel);
    fs::create_dir_all(shadow_file.parent().unwrap()).unwrap();

    let mut edit_inmem_runs = Vec::new();
    let mut edit_disk_runs = Vec::new();
    for i in 0..9 {
        let variant = format!("{orig_src}\n// bench-iter-{i}\npub fn bench_edit_probe_{i}() -> u32 {{ {i} }}\n");
        let t_mem = std::time::Instant::now();
        let changed_mem = g
            .update_file_bytes(target_rel, variant.as_bytes(), i as u64 + 1)
            .expect("update_file_bytes");
        edit_inmem_runs.push(t_mem.elapsed().as_secs_f64() * 1000.0);
        assert!(changed_mem);

        let variant_disk = format!("{orig_src}\n// bench-disk-{i}\npub fn bench_disk_probe_{i}() -> u32 {{ {i} }}\n");
        fs::write(&shadow_file, &variant_disk).unwrap();
        let t0 = std::time::Instant::now();
        let changed = g.update_file(shadow.path(), target_rel).expect("update_file");
        edit_disk_runs.push(t0.elapsed().as_secs_f64() * 1000.0);
        assert!(changed, "expected update_file to detect content change on iter {i}");
    }
    rehydrate_runs.sort_by(|a, b| a.total_cmp(b));
    edit_inmem_runs.sort_by(|a, b| a.total_cmp(b));
    edit_disk_runs.sort_by(|a, b| a.total_cmp(b));
    let summary = format!(
        "KITE_GRAPH_BENCH files={} symbols={} edges={} ram_mb={:.2} disk_mb={:.2} cold_build_ms={:.2} rehydrate_med_ms={:.2} rehydrate_min_ms={:.2} rehydrate_max_ms={:.2} edit_inmem_med_ms={:.3} edit_inmem_p90_ms={:.3} edit_disk_med_ms={:.3} edit_disk_p90_ms={:.3} snapshot_rebuilt={}",
        stats.files,
        stats.symbols,
        stats.edges,
        stats.approx_ram_bytes as f64 / 1048576.0,
        stats.last_disk_bytes as f64 / 1048576.0,
        cold_build_ms,
        rehydrate_runs[rehydrate_runs.len() / 2],
        rehydrate_runs[0],
        *rehydrate_runs.last().unwrap(),
        edit_inmem_runs[edit_inmem_runs.len() / 2],
        edit_inmem_runs[(edit_inmem_runs.len() * 9) / 10],
        edit_disk_runs[edit_disk_runs.len() / 2],
        edit_disk_runs[(edit_disk_runs.len() * 9) / 10],
        build_stats.snapshot_rebuilt
    );
    println!("{summary}");
    if let Ok(out_path) = std::env::var("KITE_GRAPH_BENCH_OUT") {
        let _ = fs::write(out_path, format!("{summary}\n"));
    }
}
