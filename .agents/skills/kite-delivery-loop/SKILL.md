---
name: kite-delivery-loop
description: "Trigger: new feature, UI fix, verify slice, delivery loop, quality gate, release build. Calibrate Tier 1/2/3 verification and separate builds from E2E."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.1"
---

## Activation Contract

Load before proposing, verifying, or closing changes — or packaging a release — in Kite Code.

## Hard Rules

- **Lowest honest tier** (`references/verifier-checklist.md` §0): **Tier 1** (micro), **Tier 2** (scoped visual), or **Tier 3** (full 4-lane).
- **End-to-end flow discipline**: run `grill-to-odd` before drafting Tier 2/3 feature/UX ODDs, execute large vertical `T#` slices in fresh subagent contexts, run `simplify-code` pre-review on Tier 3 / multi-file diffs (~150+ lines), use `exploratory-qa` for live visual/flow sweeps, and close large ODDs with a short `reflect` + `correct` pass.
- **Build / Release separation & local fast path**: routine local desktop iterations use `npm run update:fast` (atomic exe swap) or `npm run release:fast` (incremental local profile); reserve full non-incremental NSIS releases for public/versioned releases or installer/asset changes. Packaging runs unit tests + build only (or `--skip-tests` if green) and **never** re-runs `verify:gate`, CDP E2E, or Verifier; reserve `--profile full` for manual milestone audits.
- **Public push -> Release drift tracking**: routine or internal pushes to `main` do not require cutting a new binary release on every commit, but after pushing user-facing changes to public `main` (`matiasts4/kite` or `matiasts4/kite-ctx`), check whether `main` is ahead of the latest GitHub Release tag and explicitly track/flag a pending public release (`--channel=public --github` / `kite-ctx` tag) so public installers and `kitecode.dev` stay synchronized.
- **Rust monolith boundary**: place new self-contained zero-Tauri Rust domains (`> 300 LOC`) in `src-tauri/crates/kite-<domain>/` (using `[workspace.dependencies]`, `[profile.release.package.<crate>] opt-level = 2`, and `scripts/clean-artifacts.mjs`); keep `src-tauri/src/` for thin `#[tauri::command]` shims and desktop glue.
- **No false-green closeouts**: never close Tier 2/3 ODD tasks `[x]` on `FAILED`, `INCOMPLETE`, or `FAST_ONLY`; Tier 1 closes on `--tier micro` `PASS`.
- **Static gates**: every code tier runs `verify:ipc` and `verify:design` (including Windows hidden-subprocess hygiene rules `no-unhidden-rust-command` and `no-unhidden-node-spawn`) via `verify:gate`.
- **Swarm / Multi-Agent Test Hygiene**: Never run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, `--no-default-features`, `CARGO_TARGET_DIR`/`--target-dir` overrides, `vcvars64.bat`, raw `vitest related`, or unfiltered worker `vitest run` / `npm test` (enforced mechanically by `kite-ctx` `PreToolUse`). On Windows, if `cargo`/`vitest` hits sandbox denials (`os error 5`, `kernel32.lib`, `@canto-ui`), re-run with `BypassSandbox: true` on the inherited warm `CARGO_TARGET_DIR`. In parallel waves editing `kite-code` (`src-tauri/src/`), workers test only standalone crates (`-p <crate>`) or targeted Vitest (`npx vitest run <file>`) and defer **one** batched `cargo check --bins` + `--bin kite-code -- --test-threads=1 <mod1>:: <mod2>::` (plus full `tsc`/`verify:gate`) to wave close or Sentinel.
- **Encode recurring failures**: when the same mistake repeats twice, promote it via `.agents/skills/correct/SKILL.md` into types or `scripts/quality/` (with a concrete replacement hint) instead of duplicating prose in `AGENTS.md`.

## Decision Gates

| Situation | Action |
|---|---|
| Tier 1 (copy, assets, tests, logic) | `npm run verify:gate -- --tier micro` (`verify:gate:fast` if no `.tsx`/`.css` changed). |
| Tier 2 (1-view tweak, `Risk: none`) | `npm run verify:gate -- --tier scoped --spec <spec>` (`--rebuild-rust` if Rust); check 1–2 PNGs (§2A). |
| Escalation (shell/UI kit, >1 area, IPC, `Risk: item 1–6`) | Escalate to **Tier 3**. |
| Tier 3 (feature/structural/IPC/risk) | Proposer (§1) -> approval -> Builder -> `verify:gate` -> Verifier (§2B). |
| Build / Release | Unit tests (`npm test` / `release:fast` / `--skip-tests`) + build only; no E2E. |
| Public push to `main` | If user-facing changes are ahead of the latest GitHub Release tag, record/flag a pending public release (`--channel=public --github` or `kite-ctx` tag) instead of silently letting releases drift. |
| Cloud sandbox / Verifier `REJECT` | Mark CDP/Cargo `[NEEDS LOCAL VERIFICATION]`; on `REJECT`, fix & re-verify (max 2 rounds). |

## Execution Steps

1. Classify Tier (`references/verifier-checklist.md` §0).
2. Tier 1/2: RED -> GREEN (`ui/` + typed IPC); verify via `--tier micro` or `--tier scoped --spec` + §2A.
3. Tier 3: Lanes 1–4 (`Proposer -> Builder -> verify:gate -> Verifier`).
4. Build/Release: unit tests + build only.

## Output Contract

Report: Tier, ODD (`S#`, `T#`), gate/build verdict, inspected PNGs + Verifier verdict (Tier 2/3), and `Risk:` line.

## References

- [references/verifier-checklist.md](references/verifier-checklist.md) — Tier matrix, escalation, Proposer, §2A/§2B.
- [../../../scripts/quality/gate.config.json](../../../scripts/quality/gate.config.json) — IPC/design & area routing.
- [../grill-to-odd/SKILL.md](../grill-to-odd/SKILL.md) — Pre-ODD grilling with behavior options and vertical slices.
- [../simplify-code/SKILL.md](../simplify-code/SKILL.md) — 4-angle pre-review cleanup (`Reuse`, `Quality`, `Efficiency`, `Altitude`).
- [../exploratory-qa/SKILL.md](../exploratory-qa/SKILL.md) — Live zero-noise dogfooding over Desktop CDP or Kite Browser.
- [../kite-desktop-qa/SKILL.md](../kite-desktop-qa/SKILL.md) — Desktop CDP E2E & sabotage.
- [../../../docs/RELEASING.md](../../../docs/RELEASING.md) — Release packaging rules.
