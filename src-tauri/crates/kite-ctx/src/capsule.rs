//! Context capsule compiler and focused graph query operations built on
//! [`GraphPool`] and [`EpistemicStore`].

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use kite_graph::{AffectedTest, CallPath, ImpactNode, NeighborRef, SymbolHit};
use serde::{Deserialize, Serialize};

use crate::epistemic::{EpistemicDelivery, EpistemicScope};
use crate::error::Result;
use crate::graph_pool::GraphPool;
use crate::ledger::LedgerEventInput;
use crate::output_budget::slice_utf8_prefix;
use crate::tokens::estimate_tokens;
use crate::workspace_cache;
use crate::ContextEngine;

pub const DEFAULT_CAPSULE_BUDGET_TOKENS: usize = 2000;
pub const MIN_CAPSULE_BUDGET_TOKENS: usize = 256;
pub const MAX_CAPSULE_BUDGET_TOKENS: usize = 16_000;

/// Request payload for compiling a budget-capped semantic context capsule.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapsuleRequest {
    pub cwd: String,
    pub query: String,
    #[serde(default)]
    pub symbols: Option<Vec<String>>,
    #[serde(default)]
    pub files: Option<Vec<String>>,
    #[serde(default)]
    pub budget_tokens: Option<usize>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub parent_session_id: Option<String>,
    #[serde(default)]
    pub swarm_id: Option<String>,
    #[serde(default)]
    pub include_tests: Option<bool>,
    #[serde(default)]
    pub include_git_diff: Option<bool>,
    #[serde(default)]
    pub fresh: Option<bool>,
}

/// Response returned by [`compile_context_capsule`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapsuleResponse {
    pub text: String,
    pub delivered_tokens: usize,
    pub budget_tokens: usize,
    pub focal_count: usize,
    pub stubbed_count: usize,
    pub diffed_count: usize,
    pub neighbor_count: usize,
    pub affected_tests: Vec<String>,
    pub elapsed_ms: f64,
    pub ccr_hash: Option<String>,
}

/// Request payload for `graph_explore`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphExploreRequest {
    pub cwd: String,
    pub query: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub budget_tokens: Option<usize>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub swarm_id: Option<String>,
    #[serde(default)]
    pub fresh: Option<bool>,
}

/// Response returned by [`execute_graph_explore`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphExploreResponse {
    pub text: String,
    pub symbols: Vec<SymbolHit>,
    pub neighbors: Vec<NeighborRef>,
    pub paths: Vec<CallPath>,
    pub delivered_tokens: usize,
    pub elapsed_ms: f64,
}

/// Request payload for `graph_impact`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphImpactRequest {
    pub cwd: String,
    pub target: String,
    #[serde(default)]
    pub max_depth: Option<usize>,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Response returned by [`execute_graph_impact`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphImpactResponse {
    pub text: String,
    pub target: String,
    pub nodes: Vec<ImpactNode>,
    pub affected_tests: Vec<AffectedTest>,
    pub elapsed_ms: f64,
}

/// Request payload for `graph_affected`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphAffectedRequest {
    pub cwd: String,
    #[serde(default)]
    pub files: Option<Vec<String>>,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Response returned by [`execute_graph_affected`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphAffectedResponse {
    pub text: String,
    pub changed_files: Vec<String>,
    pub affected_tests: Vec<AffectedTest>,
    pub elapsed_ms: f64,
}

fn clamp_budget(budget: Option<usize>) -> usize {
    budget
        .unwrap_or(DEFAULT_CAPSULE_BUDGET_TOKENS)
        .clamp(MIN_CAPSULE_BUDGET_TOKENS, MAX_CAPSULE_BUDGET_TOKENS)
}

fn read_lines_cached(root: &Path, rel_path: &str, start_line: u32, end_line: u32) -> String {
    let abs = root.join(rel_path);
    let Ok(bytes) = workspace_cache::global().read_file_cached(&abs) else {
        return String::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return String::new();
    }
    let s = start_line.saturating_sub(1) as usize;
    let e = (end_line.max(start_line) as usize).min(lines.len());
    if s >= e {
        return String::new();
    }
    lines[s..e].join("\n")
}

fn repo_key_for(canonical: &Path) -> String {
    crate::epistemic::logical_repo_key_for(canonical)
}

fn run_git_diff_compact(canonical: &Path, files: &[String]) -> Option<String> {
    if files.is_empty() || !canonical.join(".git").exists() {
        return None;
    }
    let mut cmd = crate::hidden_command("git");
    cmd.current_dir(canonical)
        .arg("diff")
        .arg("--unified=2")
        .arg("--");
    for f in files.iter().take(12) {
        cmd.arg(f);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn infer_git_modified_files(canonical: &Path) -> Vec<String> {
    if !canonical.join(".git").exists() {
        return Vec::new();
    }
    let Ok(output) = crate::hidden_command("git")
        .current_dir(canonical)
        .args(["status", "--porcelain"])
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let trimmed = line.get(3..)?.trim();
            if trimmed.is_empty() {
                return None;
            }
            let path = trimmed
                .split(" -> ")
                .last()
                .unwrap_or(trimmed)
                .trim_matches('"');
            Some(path.replace('\\', "/"))
        })
        .collect()
}

fn pack_under_budget(
    sections: Vec<(&str, String)>,
    budget_tokens: usize,
    engine: Option<&ContextEngine>,
    feature_key: &str,
) -> (String, Option<String>) {
    let mut full_raw = String::new();
    for (title, body) in &sections {
        if body.trim().is_empty() {
            continue;
        }
        if !full_raw.is_empty() {
            full_raw.push_str("\n\n");
        }
        full_raw.push_str(&format!("## {title}\n{body}"));
    }

    if estimate_tokens(&full_raw) <= budget_tokens {
        return (full_raw, None);
    }

    let max_bytes = budget_tokens.saturating_mul(4);
    let mut packed = String::new();
    let mut overflow = false;

    for (title, body) in &sections {
        if body.trim().is_empty() {
            continue;
        }
        let block = if packed.is_empty() {
            format!("## {title}\n{body}")
        } else {
            format!("\n\n## {title}\n{body}")
        };
        if estimate_tokens(&packed) + estimate_tokens(&block) <= budget_tokens {
            packed.push_str(&block);
        } else {
            overflow = true;
            let remaining_tokens = budget_tokens.saturating_sub(estimate_tokens(&packed));
            if remaining_tokens >= 32 {
                let remaining_bytes = remaining_tokens.saturating_mul(4).saturating_sub(24);
                let prefix = slice_utf8_prefix(&block, remaining_bytes);
                if !prefix.trim().is_empty() {
                    packed.push_str(prefix.trim_end());
                    packed.push_str("\n...");
                }
            }
            break;
        }
    }

    // Hard UTF-8-safe ceiling guarantee.
    if estimate_tokens(&packed) > budget_tokens {
        let safe_bytes = max_bytes.saturating_sub(64).min(packed.len());
        packed = slice_utf8_prefix(&packed, safe_bytes).to_string();
    }

    let ccr_hash = if overflow {
        engine.and_then(|eng| {
            let hash = eng
                .ccr()
                .put(&full_raw, &packed, "capsule_overflow", feature_key)
                .ok()?;
            let marker = format!("\n\n[overflow -> <<ccr:{hash}>>]");
            if estimate_tokens(&packed) + estimate_tokens(&marker) <= budget_tokens {
                packed.push_str(&marker);
            }
            Some(hash)
        })
    } else {
        None
    };

    (packed, ccr_hash)
}

/// Compile a deterministic, budget-capped context capsule from `GraphPool` + `EpistemicStore`.
pub fn compile_context_capsule(
    engine: Option<&ContextEngine>,
    pool: &GraphPool,
    req: &CapsuleRequest,
) -> Result<CapsuleResponse> {
    let start = Instant::now();
    let budget_tokens = clamp_budget(req.budget_tokens);
    let cwd_path = PathBuf::from(req.cwd.trim());
    let canonical = cwd_path.canonicalize().unwrap_or(cwd_path);
    let repo_key = repo_key_for(&canonical);
    let fresh = req.fresh.unwrap_or(false);
    let include_tests = req.include_tests.unwrap_or(true);
    let include_git_diff = req.include_git_diff.unwrap_or(true);

    let graph_view = pool.get_or_open_view(&canonical)?;
    let (focal_hits, neighbors, affected) = {
        let mut focal: Vec<SymbolHit> = Vec::new();
        let mut seen_syms = HashSet::new();

        if let Some(ref explicit_files) = req.files {
            for rel in explicit_files {
                for hit in graph_view.file_symbols(rel) {
                    if seen_syms.insert(hit.sym_id) {
                        focal.push(hit);
                    }
                }
            }
        }
        if let Some(ref explicit_syms) = req.symbols {
            for sym in explicit_syms {
                for hit in graph_view.search_symbols(sym, 4) {
                    if seen_syms.insert(hit.sym_id) {
                        focal.push(hit);
                    }
                }
            }
        }
        if !req.query.trim().is_empty() {
            for hit in graph_view.search_symbols(&req.query, 12) {
                if seen_syms.insert(hit.sym_id) {
                    focal.push(hit);
                }
            }
        }
        focal.truncate(16);

        let mut neighbor_map: HashMap<u32, NeighborRef> = HashMap::new();
        let mut focal_files = Vec::new();
        let mut seen_files = HashSet::new();
        for hit in &focal {
            if seen_files.insert(hit.rel_path.clone()) {
                focal_files.push(hit.rel_path.clone());
            }
            for nr in graph_view.neighbors_1hop(hit.sym_id, 6) {
                if !seen_syms.contains(&nr.sym_id) {
                    neighbor_map.entry(nr.sym_id).or_insert(nr);
                }
            }
        }
        let mut neighbors: Vec<NeighborRef> = neighbor_map.into_values().collect();
        neighbors.sort_by(|a, b| a.rel_path.cmp(&b.rel_path).then(a.start_line.cmp(&b.start_line)));
        neighbors.truncate(24);

        let affected = if include_tests && !focal_files.is_empty() {
            graph_view.affected_tests(&focal_files, 16)
        } else {
            Vec::new()
        };

        (focal, neighbors, affected)
    };

    let scope = req
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|sid| {
            EpistemicScope::session(sid)
                .with_parent(req.parent_session_id.clone())
                .with_swarm(req.swarm_id.clone())
        });
    let epi = engine.map(|e| e.epistemic());

    let mut focal_blocks = Vec::with_capacity(focal_hits.len());
    let mut planned_commits: Vec<(String, crate::epistemic::EpistemicRecord)> = Vec::new();
    let mut raw_tokens_acc = 0usize;
    let mut stubbed_count = 0usize;
    let mut diffed_count = 0usize;
    let mut focal_files = Vec::new();
    let mut seen_files = HashSet::new();

    for hit in &focal_hits {
        if seen_files.insert(hit.rel_path.clone()) {
            focal_files.push(hit.rel_path.clone());
        }
        let body = read_lines_cached(&canonical, &hit.rel_path, hit.start_line, hit.end_line);
        raw_tokens_acc += estimate_tokens(&body);

        if let (Some(store), Some(ref sc)) = (epi, &scope) {
            let (delivery, planned) = store.plan_symbol_delivery(
                sc,
                &repo_key,
                &hit.rel_path,
                &hit.fqn,
                hit.start_line,
                hit.end_line,
                &hit.body_blake3,
                &hit.sig_blake3,
                &body,
                fresh,
            )?;
            let anchor = format!("{} ({}:{}-{}", hit.fqn, hit.rel_path, hit.start_line, hit.end_line);
            match delivery {
                EpistemicDelivery::Full { content, turn } => {
                    focal_blocks.push(format!("### {anchor}, t#{turn})\n{content}"));
                    if let Some(rec) = planned {
                        planned_commits.push((anchor, rec));
                    }
                }
                EpistemicDelivery::UnchangedStub { stub, .. } => {
                    stubbed_count += 1;
                    focal_blocks.push(stub);
                }
                EpistemicDelivery::SymbolDiff { diff, .. } => {
                    diffed_count += 1;
                    focal_blocks.push(diff);
                    if let Some(rec) = planned {
                        planned_commits.push((hit.fqn.clone(), rec));
                    }
                }
            }
        } else {
            focal_blocks.push(format!(
                "### {} ({}:{}-{})\n{body}",
                hit.fqn, hit.rel_path, hit.start_line, hit.end_line
            ));
        }
    }

    let neighbor_lines: Vec<String> = neighbors
        .iter()
        .map(|nr| {
            let sig = read_lines_cached(&canonical, &nr.rel_path, nr.start_line, nr.sig_end_line);
            let one_line = sig.lines().next().unwrap_or(nr.fqn.as_str()).trim();
            format!(
                "- [{} {}] {}:{} `{one_line}`",
                nr.direction, nr.edge_kind, nr.rel_path, nr.start_line
            )
        })
        .collect();

    let test_paths: Vec<String> = affected.iter().map(|t| t.rel_path.clone()).collect();
    let test_lines: Vec<String> = affected
        .iter()
        .map(|t| format!("- {} ({})", t.rel_path, t.reason))
        .collect();

    let diff_section = if include_git_diff && !focal_files.is_empty() {
        let dirty_focal: Vec<String> = match pool.git_dirty_files(&canonical) {
            Some(dirty_set) => focal_files
                .iter()
                .filter(|f| dirty_set.contains(f.as_str()))
                .cloned()
                .collect(),
            None => Vec::new(),
        };
        if dirty_focal.is_empty() {
            String::new()
        } else {
            let raw_diff = pool
                .git_diff_for_files(&canonical, &dirty_focal)
                .or_else(|| run_git_diff_compact(&canonical, &dirty_focal))
                .unwrap_or_default();
            const MAX_DIFF_BYTES: usize = 1_600;
            if raw_diff.len() > MAX_DIFF_BYTES {
                format!("{}\n... [diff truncated]", slice_utf8_prefix(&raw_diff, MAX_DIFF_BYTES).trim_end())
            } else {
                raw_diff
            }
        }
    } else {
        String::new()
    };

    let sections = vec![
        ("Focal Symbols", focal_blocks.join("\n\n")),
        ("1-Hop Signatures", neighbor_lines.join("\n")),
        ("Affected Tests", test_lines.join("\n")),
        ("Recent Git Diff", diff_section),
    ];

    let (text, ccr_hash) = pack_under_budget(sections, budget_tokens, engine, "graph_capsule");
    // Only commit epistemic seen state for symbols that survived budget packing without truncation drop.
    if let (Some(store), Some(ref sc)) = (epi, &scope) {
        for (anchor, rec) in planned_commits {
            if text.contains(&anchor) {
                let _ = store.commit_planned_delivery(sc, &repo_key, rec);
            }
        }
    }
    let delivered_tokens = estimate_tokens(&text);
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;

    if let Some(eng) = engine {
        let _ = eng.ledger().record(&LedgerEventInput {
            session_id: req
                .session_id
                .clone()
                .unwrap_or_else(|| "capsule".to_string()),
            agent: "kite-ctx".to_string(),
            provider: "local".to_string(),
            model: "graph-capsule".to_string(),
            category: "capsule".to_string(),
            command_or_tool: "graph_capsule".to_string(),
            raw_tokens: raw_tokens_acc.max(delivered_tokens),
            compressed_tokens: delivered_tokens,
            cache_hit: stubbed_count > 0,
            overhead_ms: elapsed_ms as u64,
        });
    }

    Ok(CapsuleResponse {
        text,
        delivered_tokens,
        budget_tokens,
        focal_count: focal_hits.len(),
        stubbed_count,
        diffed_count,
        neighbor_count: neighbors.len(),
        affected_tests: test_paths,
        elapsed_ms,
        ccr_hash,
    })
}

/// Run a ranked semantic symbol exploration query with 1-hop neighbors and paths.
pub fn execute_graph_explore(
    engine: Option<&ContextEngine>,
    pool: &GraphPool,
    req: &GraphExploreRequest,
) -> Result<GraphExploreResponse> {
    let start = Instant::now();
    let cwd_path = PathBuf::from(req.cwd.trim());
    let canonical = cwd_path.canonicalize().unwrap_or(cwd_path);
    let repo_key = repo_key_for(&canonical);
    let limit = req.limit.unwrap_or(8).clamp(1, 32);
    let budget_tokens = clamp_budget(req.budget_tokens);
    let fresh = req.fresh.unwrap_or(false);

    let graph_view = pool.get_or_open_view(&canonical)?;
    let explore = graph_view.explore(&req.query, limit);

    let scope = req
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|sid| EpistemicScope::session(sid).with_swarm(req.swarm_id.clone()));
    let epi = engine.map(|e| e.epistemic());

    let mut blocks = Vec::with_capacity(explore.symbols.len());
    let mut planned_commits: Vec<(String, crate::epistemic::EpistemicRecord)> = Vec::new();
    for hit in &explore.symbols {
        let body = read_lines_cached(&canonical, &hit.rel_path, hit.start_line, hit.end_line);
        if let (Some(store), Some(ref sc)) = (epi, &scope) {
            let (delivery, planned) = store.plan_symbol_delivery(
                sc,
                &repo_key,
                &hit.rel_path,
                &hit.fqn,
                hit.start_line,
                hit.end_line,
                &hit.body_blake3,
                &hit.sig_blake3,
                &body,
                fresh,
            )?;
            let anchor = format!("{} ({}:{}-{}", hit.fqn, hit.rel_path, hit.start_line, hit.end_line);
            match delivery {
                EpistemicDelivery::Full { content, turn } => {
                    blocks.push(format!("### {anchor}, t#{turn})\n{content}"));
                    if let Some(rec) = planned {
                        planned_commits.push((anchor, rec));
                    }
                }
                EpistemicDelivery::UnchangedStub { stub, .. } => blocks.push(stub),
                EpistemicDelivery::SymbolDiff { diff, .. } => {
                    blocks.push(diff);
                    if let Some(rec) = planned {
                        planned_commits.push((hit.fqn.clone(), rec));
                    }
                }
            }
        } else {
            blocks.push(format!(
                "### {} ({}:{}-{})\n{body}",
                hit.fqn, hit.rel_path, hit.start_line, hit.end_line
            ));
        }
    }

    let path_lines: Vec<String> = explore
        .paths
        .iter()
        .map(|p| format!("- {} --[{}]--> {}", p.from_fqn, p.edge_kind, p.to_fqn))
        .collect();

    let (text, _) = pack_under_budget(
        vec![
            ("Symbols", blocks.join("\n\n")),
            ("Paths", path_lines.join("\n")),
        ],
        budget_tokens,
        engine,
        "graph_explore",
    );
    if let (Some(store), Some(ref sc)) = (epi, &scope) {
        for (anchor, rec) in planned_commits {
            if text.contains(&anchor) {
                let _ = store.commit_planned_delivery(sc, &repo_key, rec);
            }
        }
    }
    let delivered_tokens = estimate_tokens(&text);

    Ok(GraphExploreResponse {
        text,
        symbols: explore.symbols,
        neighbors: explore.neighbors,
        paths: explore.paths,
        delivered_tokens,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Compute reverse-dependency blast radius and affected tests for `req.target`.
pub fn execute_graph_impact(
    pool: &GraphPool,
    req: &GraphImpactRequest,
) -> Result<GraphImpactResponse> {
    let start = Instant::now();
    let cwd_path = PathBuf::from(req.cwd.trim());
    let canonical = cwd_path.canonicalize().unwrap_or(cwd_path);
    let max_depth = req.max_depth.unwrap_or(3).clamp(1, 6);
    let limit = req.limit.unwrap_or(32).clamp(1, 128);

    let graph_view = pool.get_or_open_view(&canonical)?;
    let (nodes, affected_tests) = {
        let nodes = graph_view.impact(&req.target, max_depth, limit);
        let mut touched_files: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        for n in &nodes {
            if seen.insert(n.rel_path.clone()) {
                touched_files.push(n.rel_path.clone());
            }
        }
        if touched_files.is_empty() {
            touched_files.push(req.target.clone());
        }
        let tests = graph_view.affected_tests(&touched_files, limit);
        (nodes, tests)
    };

    let mut lines = vec![format!("Impact for `{}` ({} node(s)):", req.target, nodes.len())];
    for n in &nodes {
        lines.push(format!(
            "- d{} [{}] {} ({})",
            n.depth, n.via_edge, n.fqn, n.rel_path
        ));
    }
    if !affected_tests.is_empty() {
        lines.push(format!("Affected tests ({}):", affected_tests.len()));
        for t in &affected_tests {
            lines.push(format!("- {} ({})", t.rel_path, t.reason));
        }
    }

    Ok(GraphImpactResponse {
        text: lines.join("\n"),
        target: req.target.clone(),
        nodes,
        affected_tests,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Resolve tests affected by explicit or git-modified workspace files.
pub fn execute_graph_affected(
    pool: &GraphPool,
    req: &GraphAffectedRequest,
) -> Result<GraphAffectedResponse> {
    let start = Instant::now();
    let cwd_path = PathBuf::from(req.cwd.trim());
    let canonical = cwd_path.canonicalize().unwrap_or(cwd_path);
    let limit = req.limit.unwrap_or(32).clamp(1, 128);

    let graph_view = pool.get_or_open_view(&canonical)?;
    let changed_files = match req.files.as_ref() {
        Some(list) if !list.is_empty() => list
            .iter()
            .map(|p| p.replace('\\', "/"))
            .collect::<Vec<_>>(),
        _ => match pool.git_dirty_files(&canonical) {
            Some(set) => {
                let mut v: Vec<String> = set.into_iter().collect();
                v.sort();
                v
            }
            None => infer_git_modified_files(&canonical),
        },
    };
    let affected_tests = graph_view.affected_tests(&changed_files, limit);

    let mut lines = vec![format!(
        "Affected tests for {} changed file(s): {}",
        changed_files.len(),
        affected_tests.len()
    )];
    for t in &affected_tests {
        lines.push(format!("- {} ({})", t.rel_path, t.reason));
    }

    Ok(GraphAffectedResponse {
        text: lines.join("\n"),
        changed_files,
        affected_tests,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
#[path = "capsule_slot_tests.rs"]
mod capsule_slot_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph_pool::ENV_GRAPH_CACHE_DIR;

    fn setup_sample_repo() -> (tempfile::TempDir, tempfile::TempDir) {
        let cache = tempfile::tempdir().unwrap();
        let ws = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(ws.path().join("src")).unwrap();
        std::fs::write(
            ws.path().join("src/math.rs"),
            "pub fn compute_total(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 3;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    k\n}\n",
        )
        .unwrap();
        std::fs::write(
            ws.path().join("src/math_test.rs"),
            "#[test]\nfn test_compute_total() {\n    assert!(compute_total(1) > 0);\n}\n",
        )
        .unwrap();
        (ws, cache)
    }

    #[test]
    fn capsule_turn1_full_turn2_stub_and_post_edit_diff_plus_queries() {
        let (ws, cache) = setup_sample_repo();
        let old_env = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, cache.path());

        let engine = ContextEngine::open_in_memory().unwrap();
        let pool = GraphPool::new(2);
        let cwd = ws.path().to_string_lossy().to_string();

        // Turn 1: full body
        let r1 = compile_context_capsule(
            Some(&engine),
            &pool,
            &CapsuleRequest {
                cwd: cwd.clone(),
                query: "compute_total".into(),
                symbols: None,
                files: None,
                budget_tokens: Some(1200),
                session_id: Some("cap-s1".into()),
                parent_session_id: None,
                swarm_id: None,
                include_tests: Some(true),
                include_git_diff: Some(false),
                fresh: Some(false),
            },
        )
        .unwrap();
        assert!(r1.focal_count >= 1);
        assert_eq!(r1.stubbed_count, 0);
        assert!(r1.text.contains("let c = b + 3;"));
        assert!(r1.delivered_tokens <= 1200);

        // Turn 2: unchanged -> epistemic stub
        let r2 = compile_context_capsule(
            Some(&engine),
            &pool,
            &CapsuleRequest {
                cwd: cwd.clone(),
                query: "compute_total".into(),
                symbols: None,
                files: None,
                budget_tokens: Some(1200),
                session_id: Some("cap-s1".into()),
                parent_session_id: None,
                swarm_id: None,
                include_tests: Some(true),
                include_git_diff: Some(false),
                fresh: Some(false),
            },
        )
        .unwrap();
        assert!(r2.stubbed_count >= 1);
        assert!(r2.text.contains("[Seen, unchanged:"));

        // Edit file & notify pool -> Turn 3 returns compact SymbolDiff
        std::fs::write(
            ws.path().join("src/math.rs"),
            "pub fn compute_total(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 99;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    k\n}\n",
        )
        .unwrap();
        pool.notify_file_changed(ws.path(), "src/math.rs").unwrap();
        let r3 = compile_context_capsule(
            Some(&engine),
            &pool,
            &CapsuleRequest {
                cwd: cwd.clone(),
                query: "compute_total".into(),
                symbols: None,
                files: None,
                budget_tokens: Some(1200),
                session_id: Some("cap-s1".into()),
                parent_session_id: None,
                swarm_id: None,
                include_tests: Some(true),
                include_git_diff: Some(false),
                fresh: Some(false),
            },
        )
        .unwrap();
        assert!(r3.diffed_count >= 1);
        assert!(r3.text.contains("+     let c = b + 99;"));

        // Budget adherence under tight limit
        let tight = compile_context_capsule(
            Some(&engine),
            &pool,
            &CapsuleRequest {
                cwd: cwd.clone(),
                query: "compute_total".into(),
                symbols: None,
                files: None,
                budget_tokens: Some(256),
                session_id: Some("cap-tight".into()),
                parent_session_id: None,
                swarm_id: None,
                include_tests: Some(true),
                include_git_diff: Some(false),
                fresh: Some(true),
            },
        )
        .unwrap();
        assert!(tight.delivered_tokens <= 256);

        // Explore
        let exp = execute_graph_explore(
            Some(&engine),
            &pool,
            &GraphExploreRequest {
                cwd: cwd.clone(),
                query: "compute_total".into(),
                limit: Some(5),
                budget_tokens: Some(1000),
                session_id: None,
                swarm_id: None,
                fresh: Some(true),
            },
        )
        .unwrap();
        assert!(!exp.symbols.is_empty());

        // Impact
        let imp = execute_graph_impact(
            &pool,
            &GraphImpactRequest {
                cwd: cwd.clone(),
                target: "compute_total".into(),
                max_depth: Some(3),
                limit: Some(16),
            },
        )
        .unwrap();
        assert!(imp.text.contains("Impact for `compute_total`"));

        // Affected
        let aff = execute_graph_affected(
            &pool,
            &GraphAffectedRequest {
                cwd,
                files: Some(vec!["src/math.rs".into()]),
                limit: Some(16),
            },
        )
        .unwrap();
        assert_eq!(aff.changed_files, vec!["src/math.rs".to_string()]);
        assert!(!aff.affected_tests.is_empty());

        match old_env {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
    }
}
