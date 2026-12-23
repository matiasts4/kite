//! Layer-2 semantic peer awareness bridge connecting `KiteSpaceWorkspaceBackend`
//! with `kite-graph` (`parse_source`, `sig_blake3`, `is_exported`, `CodeGraph::impact`)
//! and `kite-ctx::epistemic::EpistemicStore`.
//!
//! Keeps `kite-space-core` 100% standalone. All operations are fail-open so missing
//! DBs, unparseable files, or transient git errors never break sync/overlap/inspect.

use super::PeerInspectViewerScope;
use crate::hidden_exec::hidden_command;
use kite_ctx::epistemic::{
    logical_repo_key_for, EpistemicDelivery, EpistemicScope, EpistemicStore,
};
use kite_ctx::graph_pool::global_graph_pool;
use kite_ctx::store::{ContextStore, ENV_DB_PATH};
use kite_graph::{parse_source, LanguageKind};
use kite_space_core::types::TransactionRecord;
use kite_space_core::KiteSpaceEngine;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

const DELTA_CHANGED_PREFIX: &str = "pub sig changed: ";
const DELTA_REMOVED_PREFIX: &str = "pub sig removed: ";

#[derive(Debug, Clone)]
struct ExportedSig {
    name: String,
    sig_blake3: [u8; 32],
}

/// Merge two string slices preserving order and removing empty/duplicate entries.
pub(crate) fn merge_deltas_dedup(primary: &[String], secondary: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(primary.len() + secondary.len());
    let mut seen = BTreeSet::new();
    for item in primary.iter().chain(secondary.iter()) {
        let trimmed = item.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

/// Compute exported public signature deltas for files modified inside a KiteSpace slot
/// relative to `tx.base_sha` using `kite-graph::parse_source`.
pub(crate) fn compute_public_deltas(engine: &KiteSpaceEngine, tx_id: &str) -> Vec<String> {
    let Ok(tx) = engine.get_transaction(tx_id) else {
        return Vec::new();
    };
    compute_public_deltas_for_tx(engine.repo_root(), &tx)
}

fn compute_public_deltas_for_tx(repo_root: &Path, tx: &TransactionRecord) -> Vec<String> {
    let Some(slot_path) = tx.workspace_path.as_deref().map(Path::new) else {
        return Vec::new();
    };
    if !slot_path.is_dir() {
        return Vec::new();
    }

    let mut touched: BTreeSet<String> = tx
        .touched_files
        .iter()
        .map(|p| normalize_rel(p))
        .filter(|p| !p.is_empty())
        .collect();
    touched.extend(collect_slot_touched_files(slot_path, &tx.base_sha));

    let mut deltas = Vec::new();
    for rel_path in touched {
        if !matches!(LanguageKind::from_path(&rel_path), Some(l) if l != LanguageKind::Fallback) {
            continue;
        }
        let Some(base_bytes) = read_base_file_bytes(repo_root, &tx.base_sha, &rel_path) else {
            continue;
        };
        let base_sigs = extract_exported_sigs(&rel_path, &base_bytes);
        if base_sigs.is_empty() {
            continue;
        }
        let cur_sigs = std::fs::read(slot_path.join(&rel_path))
            .map(|bytes| extract_exported_sigs(&rel_path, &bytes))
            .unwrap_or_default();

        for (fqn, base_sig) in base_sigs {
            match cur_sigs.get(&fqn) {
                Some(cur_sig) if cur_sig.sig_blake3 != base_sig.sig_blake3 => {
                    deltas.push(format!("{DELTA_CHANGED_PREFIX}{rel_path}::{}", base_sig.name));
                }
                None => {
                    deltas.push(format!("{DELTA_REMOVED_PREFIX}{rel_path}::{}", base_sig.name));
                }
                Some(_) => {}
            }
        }
    }
    deltas.sort();
    deltas.dedup();
    deltas
}

/// Detect cross-file Level-2 semantic contract conflicts between `tx_id` and all live peers.
/// Checks both directions: peer changed exported symbol called by self, and self changed
/// exported symbol called by peer.
pub(crate) fn detect_semantic_symbol_conflicts(
    engine: &KiteSpaceEngine,
    tx_id: &str,
    candidate_paths: &[String],
) -> Vec<String> {
    let (Ok(self_tx), Ok(live_txs)) = (
        engine.get_transaction(tx_id),
        engine.store().list_live_transactions(),
    ) else {
        return Vec::new();
    };

    let self_files = collect_tx_and_candidate_files(&self_tx, candidate_paths);
    let self_deltas = collect_all_deltas_for_tx(engine.repo_root(), &self_tx);
    let self_slot = self_tx.workspace_path.as_deref().map(Path::new);
    let mut conflicts = Vec::new();
    let mut seen = BTreeSet::new();

    for peer in &live_txs {
        if peer.tx_id == tx_id {
            continue;
        }
        let peer_files = collect_tx_and_candidate_files(peer, &[]);
        let peer_deltas = collect_all_deltas_for_tx(engine.repo_root(), peer);
        let peer_slot = peer.workspace_path.as_deref().map(Path::new);

        push_direction_conflicts(
            engine.repo_root(),
            &peer_deltas,
            &self_files,
            self_slot,
            &format!("peer {} ({})", peer.tx_id, peer.agent_id),
            None,
            &mut seen,
            &mut conflicts,
        );
        push_direction_conflicts(
            engine.repo_root(),
            &self_deltas,
            &peer_files,
            peer_slot,
            &format!("{tx_id} ({})", self_tx.agent_id),
            Some(&format!("peer {} ({})", peer.tx_id, peer.agent_id)),
            &mut seen,
            &mut conflicts,
        );
    }

    conflicts
}

#[allow(clippy::too_many_arguments)]
fn push_direction_conflicts(
    repo_root: &Path,
    deltas: &[(String, String)],
    caller_files: &BTreeSet<String>,
    caller_slot: Option<&Path>,
    changer_label: &str,
    caller_label: Option<&str>,
    seen: &mut BTreeSet<String>,
    out: &mut Vec<String>,
) {
    for (src_rel, sym_name) in deltas {
        for caller_rel in caller_files {
            if caller_rel == src_rel
                || !file_references_symbol(repo_root, caller_slot, caller_rel, sym_name)
            {
                continue;
            }
            let msg = match caller_label {
                Some(cl) => format!(
                    "semantic contract conflict: {changer_label} changed {src_rel}::{sym_name}, referenced by {cl} in {caller_rel}"
                ),
                None => format!(
                    "semantic contract conflict: {changer_label} changed {src_rel}::{sym_name}, referenced by {caller_rel}"
                ),
            };
            if seen.insert(msg.clone()) {
                out.push(msg);
            }
        }
    }
}

/// Convert caller viewer scope metadata into a hierarchical `EpistemicScope`.
/// Returns `None` when no caller session ID is present so anonymous callers never
/// cross-contaminate another worker's epistemic ledger.
pub(crate) fn viewer_scope_to_epistemic(
    viewer_scope: Option<&PeerInspectViewerScope>,
) -> Option<EpistemicScope> {
    let viewer = viewer_scope?;
    let sid = viewer.session_id.as_deref()?.trim();
    if sid.is_empty() {
        return None;
    }
    let parent = viewer
        .parent_session_id
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty() && *p != sid)
        .map(str::to_string);
    let swarm = viewer
        .swarm_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(
        EpistemicScope::session(sid)
            .with_parent(parent)
            .with_swarm(swarm),
    )
}

/// Fail-open epistemic inspection for peer file reads during `KiteSpaceWorkspaceBackend::inspect_peer`.
pub(crate) fn try_epistemic_inspect_file(
    engine: &KiteSpaceEngine,
    tx_id: &str,
    rel_path: &str,
    start_line: Option<usize>,
    end_line: Option<usize>,
    viewer_scope: Option<&PeerInspectViewerScope>,
) -> Option<String> {
    let scope = viewer_scope_to_epistemic(viewer_scope)?;
    let store = open_epistemic_store_fail_open()?;
    let tx = engine.get_transaction(tx_id).ok()?;
    let slot_path = Path::new(tx.workspace_path.as_deref()?);
    let norm_rel = normalize_rel(rel_path);
    if norm_rel.is_empty() || norm_rel.contains("..") {
        return None;
    }
    let bytes = std::fs::read(slot_path.join(&norm_rel)).ok()?;
    let repo_key = logical_repo_key_for(engine.repo_root());
    inspect_file_with_epistemic(
        &store,
        &scope,
        &repo_key,
        &norm_rel,
        &bytes,
        start_line,
        end_line,
    )
}

/// Render a source file through `EpistemicStore` + `kite-graph::parse_source`, emitting
/// `[Seen, unchanged]` stubs for untouched symbols and compact diffs for modified symbols.
pub(crate) fn inspect_file_with_epistemic(
    epistemic: &EpistemicStore,
    scope: &EpistemicScope,
    repo_key: &str,
    rel_path: &str,
    bytes: &[u8],
    start_line: Option<usize>,
    end_line: Option<usize>,
) -> Option<String> {
    if !matches!(LanguageKind::from_path(rel_path), Some(l) if l != LanguageKind::Fallback) {
        return None;
    }
    let lines: Vec<&str> = std::str::from_utf8(bytes).ok()?.lines().collect();
    if lines.is_empty() {
        return None;
    }
    let parsed = parse_source(rel_path, bytes);
    if parsed.symbols.is_empty() {
        return None;
    }

    let min_line = start_line.unwrap_or(1).max(1) as u32;
    let max_line = end_line.unwrap_or(lines.len()).min(lines.len()) as u32;
    let norm_rel = normalize_rel(rel_path);
    let mut sections = Vec::new();

    for sym in &parsed.symbols {
        if sym.end_line < min_line || sym.start_line > max_line {
            continue;
        }
        let s_idx = sym.start_line.saturating_sub(1) as usize;
        let e_idx = (sym.end_line as usize).min(lines.len());
        if s_idx >= e_idx {
            continue;
        }
        let body = lines[s_idx..e_idx].join("\n");
        let delivery = epistemic
            .deliver_symbol(
                scope,
                repo_key,
                &norm_rel,
                &sym.fqn,
                sym.start_line,
                sym.end_line,
                &to_hex_slice(&sym.body_blake3),
                &to_hex_slice(&sym.sig_blake3),
                &body,
                false,
            )
            .ok()?;

        match delivery {
            EpistemicDelivery::UnchangedStub { stub, .. } => sections.push(stub),
            EpistemicDelivery::SymbolDiff { diff, .. } => sections.push(diff),
            EpistemicDelivery::Full { content, .. } => sections.push(format!(
                "// {norm_rel}:{}-{} {}\n{content}",
                sym.start_line, sym.end_line, sym.fqn
            )),
        }
    }

    (!sections.is_empty()).then(|| sections.join("\n\n"))
}

fn open_epistemic_store_fail_open() -> Option<EpistemicStore> {
    if cfg!(test) && std::env::var_os(ENV_DB_PATH).is_none() {
        return None;
    }
    Some(EpistemicStore::new(ContextStore::open_default().ok()?))
}

fn extract_exported_sigs(rel_path: &str, bytes: &[u8]) -> BTreeMap<String, ExportedSig> {
    parse_source(rel_path, bytes)
        .symbols
        .into_iter()
        .filter(|sym| sym.is_exported)
        .map(|sym| {
            (
                sym.fqn,
                ExportedSig {
                    name: sym.name,
                    sig_blake3: sym.sig_blake3,
                },
            )
        })
        .collect()
}

fn collect_all_deltas_for_tx(repo_root: &Path, tx: &TransactionRecord) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    let mut seen = BTreeSet::new();
    for raw in tx
        .public_deltas
        .iter()
        .cloned()
        .chain(compute_public_deltas_for_tx(repo_root, tx))
    {
        if let Some(pair) = parse_delta_target(&raw) {
            if seen.insert(pair.clone()) {
                pairs.push(pair);
            }
        }
    }
    pairs
}

fn parse_delta_target(delta: &str) -> Option<(String, String)> {
    let trimmed = delta.trim();
    let rest = trimmed
        .strip_prefix(DELTA_CHANGED_PREFIX)
        .or_else(|| trimmed.strip_prefix(DELTA_REMOVED_PREFIX))?;
    let (rel, sym) = rest.split_once("::")?;
    let norm_rel = normalize_rel(rel);
    let clean_sym = sym.trim();
    (!norm_rel.is_empty() && !clean_sym.is_empty()).then(|| (norm_rel, clean_sym.to_string()))
}

fn collect_tx_and_candidate_files(tx: &TransactionRecord, extra: &[String]) -> BTreeSet<String> {
    let mut set: BTreeSet<String> = extra
        .iter()
        .chain(tx.touched_files.iter())
        .map(|p| normalize_rel(p))
        .filter(|p| !p.is_empty())
        .collect();
    if let Some(wt) = tx.workspace_path.as_deref() {
        set.extend(collect_slot_touched_files(Path::new(wt), &tx.base_sha));
    }
    set
}

fn file_references_symbol(
    repo_root: &Path,
    slot_root: Option<&Path>,
    caller_rel: &str,
    sym_name: &str,
) -> bool {
    let candidate_path: PathBuf = slot_root
        .map(|s| s.join(caller_rel))
        .filter(|p| p.is_file())
        .unwrap_or_else(|| repo_root.join(caller_rel));

    if let Ok(bytes) = std::fs::read(&candidate_path) {
        let parsed = parse_source(caller_rel, &bytes);
        if parsed.calls.iter().any(|c| c.callee_name == sym_name)
            || parsed.imports.iter().any(|imp| {
                imp.symbols.iter().any(|s| s == sym_name) || imp.specifier.contains(sym_name)
            })
        {
            return true;
        }
    }

    if let Ok(graph_arc) = global_graph_pool().get_or_open(repo_root) {
        let impacted = graph_arc.read().impact(sym_name, 2, 32);
        return impacted
            .iter()
            .any(|node| normalize_rel(&node.rel_path) == caller_rel);
    }
    false
}

fn collect_slot_touched_files(slot_path: &Path, base_sha: &str) -> Vec<String> {
    if !slot_path.is_dir() {
        return Vec::new();
    }
    let mut set = BTreeSet::new();
    for args in [
        vec!["--no-optional-locks", "diff", "--name-only", base_sha],
        vec!["--no-optional-locks", "ls-files", "--others", "--exclude-standard"],
    ] {
        if let Ok(out) = hidden_command("git").current_dir(slot_path).args(&args).output() {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let norm = normalize_rel(line);
                    if !norm.is_empty() {
                        set.insert(norm);
                    }
                }
            }
        }
    }
    set.into_iter().collect()
}

fn read_base_file_bytes(repo_root: &Path, base_sha: &str, rel_path: &str) -> Option<Vec<u8>> {
    let out = hidden_command("git")
        .current_dir(repo_root)
        .args(["--no-optional-locks", "show", &format!("{base_sha}:{rel_path}")])
        .output()
        .ok()?;
    out.status.success().then_some(out.stdout)
}

fn normalize_rel(raw: &str) -> String {
    raw.trim().replace('\\', "/").trim_start_matches("./").to_string()
}

fn to_hex_slice(bytes: &[u8; 32]) -> String {
    let mut out = String::with_capacity(64);
    for b in bytes {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}
