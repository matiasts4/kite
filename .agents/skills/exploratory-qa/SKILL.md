---
name: exploratory-qa
description: "Trigger: exploratory QA, dogfood, test app live, QA sweep, find UI bugs. Run evidence-backed live QA via Kite Desktop CDP or Browser with zero noise."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load when running live exploratory QA against Kite Desktop (Tauri WebView2 over CDP) or a web surface (`kite_browser` / `scout`), closing visual `Tier 2/3` features, or sweeping an area for hidden regressions.

## Hard Rules

- **Real surface, real evidence**: verify against the real running desktop binary (`npm run verify:desktop:e2e`) or live target via `kite_browser` / `scout`; never treat mock-only browser lanes as desktop proof.
- **Capture silent runtime errors**: always inspect console errors, uncaught promise rejections, and `process-logs.txt` alongside visuals — silent runtime errors are high-value bugs.
- **Visual readback mandatory**: read captured PNGs before reporting a pass or diagnosing layout regressions; cover primary flows, empty/error states, keyboard navigation, and standard + compact viewports (`1366x840` + `960x680` on desktop).
- **Zero-noise silence gate**: report ONLY reproducible defects backed by severity (`P0`–`P3`), exact repro steps, expected vs actual behavior, and screenshot/log paths. If zero real defects exist, return a 1-line clean verdict — never manufacture nitpicks.
- **Single-task handoff**: when unresolved defects or human-only checks remain (Voice, Assistant, Orchestration), consolidate into at most one Kite Task via `qa-task-handoff`.

## Decision Gates

| Situation | Action |
|---|---|
| Kite Desktop Tauri shell, views, or IPC | Run sandboxed CDP specs via `kite-desktop-qa` (`npm run verify:desktop:e2e -- --spec <slug>`) and inspect `test-results/e2e/` PNGs + `process-logs.txt`. |
| Web app, docs site, or RightDock browser URL | Delegate to `role: "browser"` / `scout` using `kite_browser` compact snapshots, real interactions, console error checks, and targeted screenshots. |
| Large screenshot sweep or `>=150k`-token session | Delegate image inspection to a fresh subagent returning text-only findings per `kite-ctx` multimodal hygiene. |
| Cloud/browser sandbox without WebView2 | Run static/Vitest checks and mark desktop CDP verification `[NEEDS LOCAL VERIFICATION]`. |
| Zero reproducible bugs found | Return a concise 1-line pass verdict with inspected artifacts; create 0 tasks. |

## Execution Steps

1. Bound the QA scope (target views/URLs, core user flows, interactive/empty/error states, and viewports).
2. Execute live exploration via `kite-desktop-qa` (CDP) or `kite_browser` / `scout`, capturing console/process logs and milestone PNGs.
3. Inspect every captured PNG and log file; separate real product bugs from harness or catalog drift.
4. Deduplicate and rank verified defects (`P0` crash/data loss -> `P3` minor polish) with repro steps, expected vs actual, and exact artifact paths.
5. Output the ranked report (or 1-line clean verdict); propose 1 consolidated `qa-task-handoff` only if unresolved bugs or manual QA remain.

## Output Contract

Return tested scope, commands/tools run, inspected PNG/log paths, ranked reproducible defects (`severity`, `category`, `steps`, `expected vs actual`, `evidence`) or 1-line clean pass verdict, and optional single `qa-task-handoff` proposal.

## References

- [../kite-desktop-qa/SKILL.md](../kite-desktop-qa/SKILL.md) — Tauri WebView2 CDP runner, sandbox isolation, and sabotage checks.
- [../kite-delivery-loop/SKILL.md](../kite-delivery-loop/SKILL.md) — Tier 1/2/3 verification and visual verifier rubric.
- [../qa-task-handoff/SKILL.md](../qa-task-handoff/SKILL.md) — Consolidated Kite Tasks handoff contract.
