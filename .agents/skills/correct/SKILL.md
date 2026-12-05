---
name: correct
description: "Trigger: correct, recurring mistake, enforce rule, repeat error. Escalate recurring agent errors into types, scripts/quality lints, or tests."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load when the same mistake class happens twice across commits, reviews, or user corrections, or when asked to stop agents from repeating an error.

## Hard Rules

- **Design for local-context contributors**: assume the next agent sees only the files it opened, copies the nearest example, and takes the shortest path that compiles.
- **Mistake-class threshold**: a mistake counts as a class once it occurs twice (or repeats a rule already written in prose).
- **Enforce at the highest level that works**:
  1. **Architecture**: give state one owner, hide internals so bad imports fail, replace hand-synced lists with one source of truth, delete dead patterns agents would copy.
  2. **Types & lints (`scripts/quality/`)**: make illegal states uncompileable, or add a check whose error message names the exact replacement file, token, or helper. For existing debt, use a ratchet (fail only on newly added violations or `legacyBaseline`).
  3. **Behavioral tests**: verify observable behavior; delete tests that still pass when behavior breaks.
  4. **Docs / rules last**: only for irreducible judgment calls. Once a check enforces a rule mechanically, delete duplicated prose from `AGENTS.md`.
- **Prove the new check fails**: verify every new lint, type constraint, or test catches a real past violation before keeping it.
- **Bounded exceptions**: inline suppressions (`kite-design-ok:`) require a concrete reason and `expires=YYYY-MM-DD`.

## Decision Gates

| Situation | Action |
|---|---|
| Correction repeats a rule already in `AGENTS.md` | Promote enforcement to architecture, types, or `scripts/quality/` in the same change and trim the duplicate prose. |
| Pattern has legacy debt across untouched files | Add a diff-scoped rule or baseline ratchet in `scripts/quality/gate.config.json` so only new violations fail. |
| Rule is a pure product/UX judgment call | Keep it concise in the matching on-demand skill (not root `AGENTS.md`) with one failure-mode example. |
| Cloud sandbox without Rust/local sanitizer | Implement TS/Node quality checks + tests in `scripts/quality/quality.test.mjs`; mark local-only checks `[NEEDS LOCAL VERIFICATION]`. |

## Execution Steps

1. Mine recent commits, reverts, ODD `## Log` entries, and review notes to group repeated errors into classes.
2. Select the highest viable enforcement level (1–4) for the top recurring class and explain why any higher level was skipped.
3. Implement the structural fix or `scripts/quality/` check (including a concrete replacement `fixHint`) plus regression coverage in `scripts/quality/quality.test.mjs`.
4. Prove the check fails on a real past mistake (RED) and passes on the fixed code (GREEN).
5. Remove redundant prose replaced by the new check and run `npm run verify:gate -- --tier micro`.

## Output Contract

Return each mistake class with past evidence, chosen enforcement level (and why higher levels did not apply), RED->GREEN proof of the new check, and any duplicated prose removed.

## References

- [../../../scripts/quality/gate.config.json](../../../scripts/quality/gate.config.json) — Declarative IPC/design rules and legacy baselines.
- [../../../scripts/quality/quality.test.mjs](../../../scripts/quality/quality.test.mjs) — Automated tests for repository quality checks.
- [../../../AGENTS.md](../../../AGENTS.md) — Central repository rules and skill registry.
