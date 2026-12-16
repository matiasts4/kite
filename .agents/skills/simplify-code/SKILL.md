---
name: simplify-code
description: "Trigger: simplify, clean up diff, refactor recent changes, pre-review cleanup, altitude check. Run 4-angle reuse, quality, efficiency, and altitude cleanup."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load before final review/verification on `Tier 3` or multi-file diffs (~150+ changed lines), or whenever the user explicitly asks to simplify or clean up recent changes. Never auto-run after small `Tier 1` edits.

## Hard Rules

- **Cleanup, not rewrite or bug-hunt**: improve working changed code without rewriting untouched modules; if a real correctness bug appears, report it prominently as a separate finding.
- **Four focused angles**: inspect the full target diff across **Reuse**, **Quality**, **Efficiency**, and **Altitude** (shallow band-aids layered over broken shared defaults) per [references/review-angles.md](references/review-angles.md).
- **Evidence & Chesterton's Fence**: every finding requires `file:line` evidence and a concrete cost; check `git blame` / callers before flagging removals or compat shims, and drop low-value nits.
- **Risk-tiered edits**:
  - `SAFE` (unused imports, dead local wrappers, redundant comments): apply and verify.
  - `CAREFUL` (flatten nesting, extract local helper, remove local duplication): apply one file at a time with targeted checks; revert any edit that breaks tests.
  - `RISKY` (public APIs, IPC contracts, shared infrastructure / Altitude fixes, concurrency, error handling): flag only — never auto-apply without approval.
- **Context budget**: if the diff exceeds ~2,000 changed lines, narrow scope by directory or commit before fanning out parallel reviewers.

## Decision Gates

| Situation | Action |
|---|---|
| `Tier 1` or trivial diff | Skip unless the user explicitly requested cleanup. |
| Dry run (`"just report"` / `"don't edit"`) | Run all 4 angles and report `SAFE`/`CAREFUL`/`RISKY` findings without editing files. |
| Delegation available & moderate/large diff | Fan out up to 4 read-only reviewers in parallel with the full diff, then aggregate and apply by risk tier. |
| Delegation unavailable or small single-file diff | Run all 4 angles sequentially inline with identical evidence rules and report `"inline pass"`. |
| Altitude or public-contract finding | Mark `RISKY` and present the deeper fix to the user instead of silently refactoring shared infra. |

## Execution Steps

1. Capture the target diff (`git diff`, `git diff HEAD`, or requested range) and check line count.
2. Audit the full diff across all 4 angles in [references/review-angles.md](references/review-angles.md) (parallel read-only subagents or sequential inline).
3. Deduplicate findings, drop speculative nits, and resolve conflicts by priority: `correctness > user focus > readability/reuse > micro-perf`.
4. Apply `SAFE`, then `CAREFUL` edits (re-running targeted tests/typechecks after edits); leave `RISKY` items as explicit recommendations.
5. Report applied changes, skipped/reverted items, any surfaced correctness bugs, and `RISKY` / `Altitude` follow-ups.

## Output Contract

Return execution mode (parallel vs inline), applied `SAFE`/`CAREFUL` edits (`file:line` + angle), observed targeted verification results, separate correctness bugs (if any), and `RISKY`/`Altitude` items awaiting approval.

## References

- [references/review-angles.md](references/review-angles.md) — Exact scope and output format for Reuse, Quality, Efficiency, and Altitude reviewers.
