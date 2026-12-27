//! PreToolUse build-cache and test-graph sabotage guards for `kite-ctx`.
//!
//! Rejects catastrophic Rust cache-poisoning commands (`vcvars64.bat`, `CARGO_TARGET_DIR`
//! overrides, `--no-default-features` on `kite-code`, unfiltered monolith `cargo test`) and
//! unbounded Vitest commands (`vitest related` full-graph crawler, unfiltered worker `vitest run`
//! / `npm test`) before execution with exact replacement hints.

fn split_shell_segments(lower: &str) -> Vec<&str> {
    lower
        .split(|c| matches!(c, ';' | '\n'))
        .flat_map(|part| part.split("&&"))
        .flat_map(|part| part.split("||"))
        .map(str::trim)
        .filter(|seg| !seg.is_empty())
        .collect()
}

fn token_base(tok: &str) -> &str {
    tok.trim_matches(|c| matches!(c, '"' | '\''))
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(tok)
        .trim_end_matches(".exe")
        .trim_end_matches(".cmd")
}

/// Inspect a single shell segment for unbounded Vitest invocations.
fn detect_vitest_segment_violation(segment: &str, is_worker_mode: bool) -> Option<(&'static str, String)> {
    let tokens: Vec<&str> = segment.split_whitespace().collect();
    if tokens.is_empty() {
        return None;
    }

    // 1. Check `npm test` / `npm run test` inside worker mode without a targeted `-- <path>` arg.
    let first = token_base(tokens[0]);
    if is_worker_mode && first == "npm" {
        let is_npm_test = tokens.get(1).copied() == Some("test")
            || (tokens.get(1).copied() == Some("run") && tokens.get(2).copied() == Some("test"));
        if is_npm_test {
            let after_dd = tokens
                .iter()
                .position(|t| *t == "--")
                .map(|idx| &tokens[idx + 1..])
                .unwrap_or(&[]);
            let has_target = after_dd.iter().any(|t| !t.starts_with('-'));
            if !has_target {
                return Some((
                    "unfiltered_worker_vitest",
                    "Blocked by kite-ctx build-cache guard: do NOT run unfiltered `npm test` inside subagent/worker runs \
                     (executes all 570+ test files). Target specific suites with `npx vitest run <path/to/file.test.ts>` \
                     or `npm run verify:gate -- --tier micro`."
                        .to_string(),
                ));
            }
        }
    }

    // Locate a `vitest` command token (direct `vitest`, `npx vitest`, `pnpm exec vitest`, etc.).
    let vitest_idx = tokens.iter().position(|t| token_base(t) == "vitest")?;
    let args = &tokens[vitest_idx + 1..];

    // 2. Raw `vitest related` is always blocked (crawls all 1,900+ TS/TSX files for 5-47 min).
    if args.first().copied() == Some("related") {
        return Some((
            "raw_vitest_related",
            "Blocked by kite-ctx build-cache guard: do NOT run raw `vitest related` \
             (Vitest's full-graph crawler stalls for 5-47 min across 1,900+ files). \
             Run targeted `npx vitest run <path/to/file.test.ts>` or `npm run verify:gate -- --tier micro` \
             (which uses the static reverse-import resolver)."
                .to_string(),
        ));
    }

    // 3. Unfiltered `vitest run` / `vitest --run` inside subagent/worker mode is blocked.
    if is_worker_mode {
        let is_run_mode = args.iter().any(|a| *a == "run" || *a == "--run");
        if is_run_mode {
            let mut has_target_or_filter = false;
            let mut idx = 0;
            while idx < args.len() {
                let arg = args[idx];
                if arg == "run" || arg == "--run" {
                    idx += 1;
                    continue;
                }
                if arg == "-t" || arg == "--testnamepattern" || arg.starts_with("--testnamepattern=") {
                    has_target_or_filter = true;
                    break;
                }
                // Flags that take a separate value argument (do not count their value as a test path).
                if matches!(
                    arg,
                    "-c" | "--config"
                        | "-r"
                        | "--root"
                        | "--reporter"
                        | "--reporters"
                        | "--environment"
                        | "--pool"
                        | "--maxworkers"
                        | "--minworkers"
                        | "--maxconcurrency"
                        | "--testtimeout"
                        | "--hooktimeout"
                        | "--outputfile"
                        | "--dir"
                        | "--mode"
                        | "--project"
                ) {
                    idx += 2;
                    continue;
                }
                if arg.starts_with('-') {
                    idx += 1;
                    continue;
                }
                has_target_or_filter = true;
                break;
            }
            if !has_target_or_filter {
                return Some((
                    "unfiltered_worker_vitest",
                    "Blocked by kite-ctx build-cache guard: do NOT run unfiltered `vitest run` inside subagent/worker runs \
                     (executes all 570+ test files). Target specific suites with `npx vitest run <path/to/file.test.ts>` \
                     or `npm run verify:gate -- --tier micro`."
                        .to_string(),
                ));
            }
        }
    }

    None
}

/// Detect catastrophic build-cache and test-graph sabotage commands before execution so `PreToolUse`
/// can reject them immediately with an exact replacement hint instead of letting agents
/// burn 15-47 minutes on cold Rust rebuilds, cache-fingerprint thrashing, or full Vitest crawls.
pub fn detect_build_cache_violation(
    command: &str,
    env_has_shared_target: bool,
    is_worker_mode: bool,
) -> Option<(&'static str, String)> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    // Exempt pure non-build commands (commit messages, search tools, git inspection) when not
    // chained with another command, so mentioning `vcvars64.bat`, `cargo test --workspace`, or
    // `vitest related` inside `git commit -m "..."` or `rg "..."` never triggers a false-positive deny.
    let has_shell_chain = lower.contains("&&")
        || lower.contains("||")
        || lower.contains(';')
        || lower.contains('\n');
    if !has_shell_chain {
        let mut head_tokens = lower.split_whitespace();
        let first_tok = head_tokens.next().unwrap_or("");
        let first_base = token_base(first_tok);
        let second_tok = head_tokens.next().unwrap_or("");
        if matches!(first_base, "rg" | "grep" | "select-string" | "echo" | "write-output") {
            return None;
        }
        if first_base == "git"
            && matches!(
                second_tok,
                "commit" | "tag" | "log" | "grep" | "show" | "diff" | "status" | "branch"
            )
        {
            return None;
        }
        // Also handle `git -C <dir> commit ...`
        if first_base == "git"
            && second_tok == "-c"
            && head_tokens.nth(1).is_some_and(|sub| {
                matches!(
                    sub,
                    "commit" | "tag" | "log" | "grep" | "show" | "diff" | "status" | "branch"
                )
            })
        {
            return None;
        }
    }

    // Check Vitest / npm test sabotage first across command segments.
    for seg in split_shell_segments(&lower) {
        if let Some(hit) = detect_vitest_segment_violation(seg, is_worker_mode) {
            return Some(hit);
        }
    }

    let invokes_cargo = lower.contains("cargo ")
        || lower.starts_with("cargo\t")
        || lower.ends_with(" cargo")
        || lower == "cargo";
    if !invokes_cargo {
        return None;
    }

    // 1. Wrapping cargo with vcvars64.bat / vcvarsall.bat mutates PATH/LIB/INCLUDE and
    // invalidates shared target cache fingerprints for ring/tauri/rusqlite across every call.
    if lower.contains("vcvars64.bat")
        || lower.contains("vcvarsall.bat")
        || lower.contains("vsdevcmd.bat")
    {
        return Some((
            "vcvars_cargo_poison",
            "Blocked by kite-ctx build-cache guard: do NOT wrap cargo with vcvars64.bat/vcvarsall.bat \
             (it mutates PATH/LIB/INCLUDE and forces full recompilation of ring/tauri/rusqlite on the shared cache). \
             Use the tracked `.cargo/config.toml` (`rust-lld`) and run cargo directly with `BypassSandbox: true`."
                .to_string(),
        ));
    }

    // 2. Overriding CARGO_TARGET_DIR or passing --target-dir creates a cold 500-crate rebuild
    // (15-40 min at CARGO_BUILD_JOBS=2) and leaks multi-GB directories inside worktrees/scratch.
    let sets_target_env = lower.contains("cargo_target_dir=")
        || lower.contains("cargo_target_dir =")
        || lower.contains("env:cargo_target_dir");
    let passes_target_flag = lower.contains("--target-dir ") || lower.contains("--target-dir=");
    if (sets_target_env || passes_target_flag)
        && (env_has_shared_target
            || lower.contains("scratch")
            || lower.contains("worktrees")
            || lower.contains("$pwd")
            || lower.contains("src-tauri/target")
            || lower.contains("src-tauri\\target"))
    {
        return Some((
            "cargo_target_dir_override",
            "Blocked by kite-ctx build-cache guard: do NOT override `CARGO_TARGET_DIR` or pass `--target-dir` \
             (triggers 15-40 min cold Rust rebuilds and disk bloat). Reuse the inherited warm shared \
             `CARGO_TARGET_DIR` and run with `BypassSandbox: true` if sandbox access was denied."
                .to_string(),
        ));
    }

    // 3. `--no-default-features` on kite-code splits the Cargo feature hash unnecessarily.
    if lower.contains("--no-default-features")
        && (lower.contains("kite-code")
            || lower.contains("src-tauri/cargo.toml")
            || lower.contains("src-tauri\\cargo.toml"))
    {
        return Some((
            "no_default_features_kite_code",
            "Blocked by kite-ctx build-cache guard: do NOT pass `--no-default-features` on `kite-code` \
             (default features are already `[]` so dev/test/E2E share one warm cache; release builds pass `--features custom-protocol`)."
                .to_string(),
        ));
    }

    // 4. Inside subagent/thread runs, forbid unfiltered `cargo test` or `--workspace` on kite-code.
    if is_worker_mode && lower.contains("cargo test") {
        let targets_workspace = lower.contains("--workspace") || lower.contains("--all-targets");
        let targets_crate = lower.contains(" -p ")
            || lower.contains(" --package ")
            || lower.contains(" --package=");
        let targets_bin = lower.contains(" --bin ") || lower.contains(" --bin=");
        let targets_kite_repo = lower.contains("src-tauri/cargo.toml")
            || lower.contains("src-tauri\\cargo.toml")
            || lower.contains("kite-code");
        if targets_workspace && targets_kite_repo {
            return Some((
                "monolith_workspace_cargo_test",
                "Blocked by kite-ctx build-cache guard: do NOT run `cargo test --workspace` inside agent/worker runs. \
                 Use `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>`, \
                 or batched `--bin kite-code -- --test-threads=1 <mod1>:: <mod2>::`."
                    .to_string(),
            ));
        }
        if targets_kite_repo && !targets_crate && !targets_bin {
            return Some((
                "monolith_unfiltered_cargo_test",
                "Blocked by kite-ctx build-cache guard: do NOT run unfiltered `cargo test` on the `kite-code` monolith. \
                 Target `-p <crate>` for workspace crates or `--bin kite-code -- --test-threads=1 <module>::` for touched monolith modules."
                    .to_string(),
            ));
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::detect_build_cache_violation;

    #[test]
    fn blocks_raw_vitest_related_and_unfiltered_worker_vitest_while_allowing_targeted_runs() {
        // RED cases: raw `vitest related` blocked in both coordinator and worker mode.
        let rel_worker = detect_build_cache_violation(
            "npx vitest related --run src/lib/ipc/remote.ts",
            true,
            true,
        );
        assert_eq!(rel_worker.as_ref().map(|(c, _)| *c), Some("raw_vitest_related"));

        let rel_coord = detect_build_cache_violation(
            "npx vitest related --run src/App.tsx",
            false,
            false,
        );
        assert_eq!(rel_coord.as_ref().map(|(c, _)| *c), Some("raw_vitest_related"));

        // RED cases: unfiltered `vitest run` and `npm test` blocked in worker mode.
        let unfilt = detect_build_cache_violation("npx vitest run", true, true);
        assert_eq!(unfilt.as_ref().map(|(c, _)| *c), Some("unfiltered_worker_vitest"));

        let flags_only = detect_build_cache_violation(
            "npx vitest run --maxWorkers 4 --reporter verbose",
            true,
            true,
        );
        assert_eq!(flags_only.as_ref().map(|(c, _)| *c), Some("unfiltered_worker_vitest"));

        let npm_test = detect_build_cache_violation("npm test", true, true);
        assert_eq!(npm_test.as_ref().map(|(c, _)| *c), Some("unfiltered_worker_vitest"));

        let npm_run_test = detect_build_cache_violation("npm run test", true, true);
        assert_eq!(npm_run_test.as_ref().map(|(c, _)| *c), Some("unfiltered_worker_vitest"));

        // GREEN cases: targeted vitest runs, -t filters, coordinator unfiltered `vitest run`,
        // `npm test -- <file>`, `node --test`, and git commits / rg mentions are ALLOWED.
        assert!(detect_build_cache_violation(
            "npx vitest run src/lib/toast.test.ts",
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            "npx vitest run --reporter verbose src/components/views/chat/ChatItemRow.test.tsx",
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            r#"npx vitest run -t "renders empty state""#,
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            "npm test -- src/lib/toast.test.ts",
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation("npx vitest run", true, false).is_none());
        assert!(detect_build_cache_violation(
            "node --test scripts/quality/quality.test.mjs",
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            r#"git commit -m "guard vitest related and npx vitest run""#,
            true,
            true,
        )
        .is_none());
    }
}
