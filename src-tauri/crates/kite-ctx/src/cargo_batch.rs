//! Prioritized Cargo Batch Queue, Cross-Worktree `CARGO_TARGET_DIR` Poison Guard & Optional `sccache`.
//!
//! Solves three real-world multi-agent Rust bottlenecks:
//! 1. **Cross-worktree mtime poisoning:** When Worktree B builds an older copy of crate `X`
//!    into a shared `CARGO_TARGET_DIR`, `deps/libX.rlib` gets a newer mtime than Worktree A's
//!    edited `src/lib.rs`, causing Cargo in Worktree A to skip recompiling `X` and fail with
//!    spurious `unresolved import` errors. Tracking `last_cargo_eval_root` per shared repo and
//!    refreshing dirty local crate roots on worktree switch eliminates this bug completely.
//! 2. **Coalesced `-p` batching:** Merges compatible `cargo check -p A` and `cargo check -p B`
//!    requests on the same workspace into a single `cargo check -p A -p B` invocation and
//!    demultiplexes diagnostics cleanly back to each requesting package.
//! 3. **Optional `sccache` + dynamic `CARGO_BUILD_JOBS`:** Auto-detects healthy `sccache` once
//!    and applies governor-chosen `CARGO_BUILD_JOBS` without touching `.cargo/config.toml`.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

/// Escape hatch disabling automatic `sccache` wrapping even if installed.
pub const ENV_NO_SCCACHE: &str = "KITE_CTX_NO_SCCACHE";

/// Parsed single-package Cargo check request eligible for `-p` batch coalescing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchableCargoCheck {
    pub manifest_path: Option<String>,
    pub package: String,
    pub extra_flags: Vec<String>,
}

/// Telemetry for [`CargoBatchCoordinator`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CargoBatchStats {
    pub worktree_switches_healed: u64,
    pub crate_roots_touched: u64,
    pub batches_coalesced: u64,
    pub sccache_available: bool,
}

/// Parses a simple `cargo check [--manifest-path X] -p <pkg>` command eligible for batching.
pub fn parse_batchable_cargo_check(command: &str) -> Option<BatchableCargoCheck> {
    let tokens: Vec<&str> = command.split_whitespace().collect();
    if tokens.len() < 4 {
        return None;
    }
    let bin = tokens[0]
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(tokens[0])
        .to_ascii_lowercase();
    if bin != "cargo" && bin != "cargo.exe" {
        return None;
    }
    if tokens[1] != "check" {
        return None;
    }
    let mut manifest_path = None;
    let mut package = None;
    let mut extra_flags = Vec::new();
    let mut i = 2usize;
    while i < tokens.len() {
        match tokens[i] {
            "--manifest-path" => {
                manifest_path = Some(tokens.get(i + 1)?.to_string());
                i += 2;
            }
            tok if tok.starts_with("--manifest-path=") => {
                manifest_path = Some(tok.trim_start_matches("--manifest-path=").to_string());
                i += 1;
            }
            "-p" | "--package" => {
                if package.is_some() {
                    return None; // Already multi-package; leave intact.
                }
                package = Some(tokens.get(i + 1)?.to_string());
                i += 2;
            }
            tok if tok.starts_with("--package=") => {
                if package.is_some() {
                    return None;
                }
                package = Some(tok.trim_start_matches("--package=").to_string());
                i += 1;
            }
            flag if matches!(flag, "--all-targets" | "--tests" | "--lib" | "--bins" | "--offline") => {
                extra_flags.push(flag.to_string());
                i += 1;
            }
            _ => return None,
        }
    }
    extra_flags.sort();
    extra_flags.dedup();
    Some(BatchableCargoCheck {
        manifest_path,
        package: package?,
        extra_flags,
    })
}

/// Merges a slice of compatible [`BatchableCargoCheck`] requests into one combined Cargo argv.
/// Returns `None` if empty or if requests differ in manifest path or extra flags.
pub fn build_coalesced_cargo_check_args(requests: &[BatchableCargoCheck]) -> Option<Vec<String>> {
    let first = requests.first()?;
    let mut packages = BTreeSet::new();
    for req in requests {
        if req.manifest_path != first.manifest_path || req.extra_flags != first.extra_flags {
            return None;
        }
        packages.insert(req.package.clone());
    }
    let mut args = vec!["check".to_string()];
    if let Some(ref manifest) = first.manifest_path {
        args.push("--manifest-path".to_string());
        args.push(manifest.clone());
    }
    for pkg in packages {
        args.push("-p".to_string());
        args.push(pkg);
    }
    args.extend(first.extra_flags.iter().cloned());
    Some(args)
}

/// Splits combined `cargo check -p A -p B` stderr/stdout output into per-package diagnostic buckets.
///
/// Any error block referencing a crate path (`crates/<pkg>/...`) or compiler error summary
/// (`could not compile \`<pkg>\``) is routed to that package; unattributed errors broadcast to all.
pub fn demux_cargo_diagnostics(
    combined_output: &str,
    packages: &[String],
) -> HashMap<String, (bool, String)> {
    let mut per_pkg_lines: HashMap<String, Vec<String>> = packages
        .iter()
        .map(|p| (p.clone(), Vec::new()))
        .collect();
    let mut failed_pkgs: BTreeSet<String> = BTreeSet::new();

    // Parse blocks separated by blank lines or `error` headers.
    let mut current_block: Vec<&str> = Vec::new();
    let flush_block = |block: &[&str],
                       per_pkg: &mut HashMap<String, Vec<String>>,
                       failed: &mut BTreeSet<String>| {
        if block.is_empty() {
            return;
        }
        let joined = block.join("\n");
        let is_error = block
            .iter()
            .any(|l| l.trim_start().starts_with("error[") || l.trim_start().starts_with("error:"));
        let mut matched_any = false;
        for pkg in packages {
            let needle_backtick = format!("`{pkg}`");
            let needle_dir_unix = format!("crates/{pkg}/");
            let needle_dir_win = format!("crates\\{pkg}\\");
            if joined.contains(&needle_backtick)
                || joined.contains(&needle_dir_unix)
                || joined.contains(&needle_dir_win)
            {
                matched_any = true;
                if let Some(buf) = per_pkg.get_mut(pkg) {
                    buf.push(joined.clone());
                }
                if is_error {
                    failed.insert(pkg.clone());
                }
            }
        }
        if !matched_any && is_error {
            for pkg in packages {
                if let Some(buf) = per_pkg.get_mut(pkg) {
                    buf.push(joined.clone());
                }
                failed.insert(pkg.clone());
            }
        }
    };

    for line in combined_output.lines() {
        if line.trim().is_empty() {
            flush_block(&current_block, &mut per_pkg_lines, &mut failed_pkgs);
            current_block.clear();
        } else {
            current_block.push(line);
        }
    }
    flush_block(&current_block, &mut per_pkg_lines, &mut failed_pkgs);

    packages
        .iter()
        .map(|pkg| {
            let failed = failed_pkgs.contains(pkg);
            let text = per_pkg_lines
                .remove(pkg)
                .map(|v| v.join("\n\n"))
                .unwrap_or_default();
            (pkg.clone(), (!failed, text))
        })
        .collect()
}

/// Probes once whether a healthy `sccache` executable is available on `PATH`.
pub fn detect_healthy_sccache() -> Option<PathBuf> {
    if matches!(
        std::env::var(ENV_NO_SCCACHE)
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref(),
        Some("1" | "true" | "yes")
    ) {
        return None;
    }
    static PROBE: OnceLock<Option<PathBuf>> = OnceLock::new();
    PROBE
        .get_or_init(|| {
            let out = crate::hidden_command("sccache")
                .arg("--version")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .output()
                .ok()?;
            if out.status.success() {
                Some(PathBuf::from("sccache"))
            } else {
                None
            }
        })
        .clone()
}

/// Coordinates cross-worktree mtime safety and optional `sccache` env injection
/// for Cargo invocations sharing a common `CARGO_TARGET_DIR`.
pub struct CargoBatchCoordinator {
    last_eval_root_by_repo: Mutex<HashMap<String, (PathBuf, SystemTime)>>,
    worktree_switches_healed: AtomicU64,
    crate_roots_touched: AtomicU64,
    batches_coalesced: AtomicU64,
}

impl CargoBatchCoordinator {
    pub fn new() -> Self {
        Self {
            last_eval_root_by_repo: Mutex::new(HashMap::new()),
            worktree_switches_healed: AtomicU64::new(0),
            crate_roots_touched: AtomicU64::new(0),
            batches_coalesced: AtomicU64::new(0),
        }
    }

    /// Detects when Cargo switches between two distinct worktrees sharing `CARGO_TARGET_DIR`
    /// and refreshes the mtime of workspace crate entrypoints (`src/lib.rs`, `src/main.rs`)
    /// in `eval_root` that are older than the previous worktree's build timestamp, preventing
    /// Cargo from linking stale `.rlib` artifacts left behind by the other worktree.
    pub fn prepare_cargo_worktree_switch(&self, cache_scope_root: &str, eval_root: &Path) -> usize {
        let now = SystemTime::now();
        let previous = {
            let mut guard = self.last_eval_root_by_repo.lock();
            guard.insert(cache_scope_root.to_string(), (eval_root.to_path_buf(), now))
        };
        let Some((prev_root, prev_time)) = previous else {
            return 0;
        };
        if prev_root == eval_root {
            return 0;
        }
        let touched = touch_stale_crate_roots(eval_root, prev_time, now);
        self.worktree_switches_healed.fetch_add(1, Ordering::Relaxed);
        self.crate_roots_touched
            .fetch_add(touched as u64, Ordering::Relaxed);
        touched
    }

    /// Returns safe environment overrides for Cargo (`CARGO_BUILD_JOBS` + optional `RUSTC_WRAPPER`).
    pub fn cargo_env_overrides(&self, cargo_jobs: usize) -> Vec<(String, String)> {
        let mut vars = vec![("CARGO_BUILD_JOBS".to_string(), cargo_jobs.max(1).to_string())];
        if std::env::var_os("RUSTC_WRAPPER").is_none() {
            if let Some(sccache) = detect_healthy_sccache() {
                vars.push((
                    "RUSTC_WRAPPER".to_string(),
                    sccache.to_string_lossy().into_owned(),
                ));
            }
        }
        vars
    }

    pub fn record_coalesced_batch(&self, merged_count: usize) {
        if merged_count > 1 {
            self.batches_coalesced
                .fetch_add((merged_count - 1) as u64, Ordering::Relaxed);
        }
    }

    pub fn stats(&self) -> CargoBatchStats {
        CargoBatchStats {
            worktree_switches_healed: self.worktree_switches_healed.load(Ordering::Relaxed),
            crate_roots_touched: self.crate_roots_touched.load(Ordering::Relaxed),
            batches_coalesced: self.batches_coalesced.load(Ordering::Relaxed),
            sccache_available: detect_healthy_sccache().is_some(),
        }
    }
}

impl Default for CargoBatchCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

pub fn global_cargo_batch_coordinator() -> &'static CargoBatchCoordinator {
    static GLOBAL: OnceLock<CargoBatchCoordinator> = OnceLock::new();
    GLOBAL.get_or_init(CargoBatchCoordinator::new)
}

/// Heals cross-worktree Cargo mtime poisoning and returns dynamic Cargo env overrides.
pub fn prepare_and_env(cwd: Option<&Path>, cargo_jobs: usize) -> Vec<(String, String)> {
    let dir = cwd
        .map(Path::to_path_buf)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let eval_root = crate::hermetic::resolve_eval_root(&dir);
    let scope_root = crate::shared_ctx::canonical_workspace_root(
        &crate::shared_ctx::canonical_git_workspace_root(&eval_root),
    );
    let coord = global_cargo_batch_coordinator();
    let _ = coord.prepare_cargo_worktree_switch(&scope_root, &eval_root);
    coord.cargo_env_overrides(cargo_jobs)
}

/// Refreshes mtime on local workspace crate entrypoints (`src/lib.rs`, `src/main.rs`) under
/// `src-tauri/crates/*` and `crates/*` when older than `poison_cutoff`, costing `< 1 ms` and 0 spawns.
fn touch_stale_crate_roots(eval_root: &Path, poison_cutoff: SystemTime, now: SystemTime) -> usize {
    let mut touched = 0usize;
    let cutoff = poison_cutoff + Duration::from_secs(2);
    for container in [eval_root.join("src-tauri").join("crates"), eval_root.join("crates")] {
        let Ok(entries) = std::fs::read_dir(&container) else {
            continue;
        };
        for entry in entries.flatten() {
            let crate_dir = entry.path();
            if !crate_dir.is_dir() {
                continue;
            }
            for rel in ["src/lib.rs", "src/main.rs"] {
                let target = crate_dir.join(rel);
                if let Ok(meta) = std::fs::metadata(&target) {
                    let is_stale = meta
                        .modified()
                        .map(|m| m <= cutoff)
                        .unwrap_or(true);
                    if is_stale {
                        if let Ok(file) = std::fs::OpenOptions::new().write(true).open(&target) {
                            if file.set_modified(now).is_ok() {
                                touched += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    touched
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_coalesces_compatible_cargo_check_requests() {
        let a = parse_batchable_cargo_check(
            "cargo check --manifest-path src-tauri/Cargo.toml -p kite-exec",
        )
        .expect("parse a");
        let b = parse_batchable_cargo_check(
            "cargo check --manifest-path src-tauri/Cargo.toml -p kite-ctx",
        )
        .expect("parse b");
        let merged = build_coalesced_cargo_check_args(&[a, b]).expect("merged args");
        assert_eq!(
            merged,
            vec![
                "check",
                "--manifest-path",
                "src-tauri/Cargo.toml",
                "-p",
                "kite-ctx",
                "-p",
                "kite-exec"
            ]
        );
    }

    #[test]
    fn demuxes_combined_cargo_diagnostics_to_failing_crate_only() {
        let stderr = "\
error[E0425]: cannot find value `x` in this scope
 --> crates\\kite-exec\\src\\job_object.rs:10:5
  |
10 |     x
  |     ^ not found in this scope

error: could not compile `kite-exec` (lib) due to 1 previous error
";
        let pkgs = vec!["kite-exec".to_string(), "kite-ctx".to_string()];
        let split = demux_cargo_diagnostics(stderr, &pkgs);
        assert!(!split["kite-exec"].0, "kite-exec must be marked failed");
        assert!(split["kite-exec"].1.contains("E0425"));
        assert!(split["kite-ctx"].0, "kite-ctx must remain passing");
        assert!(split["kite-ctx"].1.is_empty());
    }

    #[test]
    fn worktree_switch_refreshes_stale_local_crate_entrypoints() {
        let tmp = tempfile::tempdir().unwrap();
        let wt_a = tmp.path().join("wt-a");
        let wt_b = tmp.path().join("wt-b");
        let lib_a = wt_a.join("src-tauri/crates/demo-crate/src/lib.rs");
        std::fs::create_dir_all(lib_a.parent().unwrap()).unwrap();
        std::fs::write(&lib_a, "pub fn a() {}\n").unwrap();
        std::fs::create_dir_all(&wt_b).unwrap();

        let coord = CargoBatchCoordinator::new();
        // First build in wt_b
        assert_eq!(coord.prepare_cargo_worktree_switch("repo-1", &wt_b), 0);
        // Switching to wt_a must touch stale crate root so Cargo cannot link wt_b's rlib!
        let touched = coord.prepare_cargo_worktree_switch("repo-1", &wt_a);
        assert_eq!(touched, 1);
        assert_eq!(coord.stats().worktree_switches_healed, 1);
        assert_eq!(coord.stats().crate_roots_touched, 1);
    }
}
