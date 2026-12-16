# 4-Angle Cleanup Reviewer Rubric

Reference for `simplify-code/SKILL.md`. Give every reviewer the full scoped diff and repository path so cross-file patterns remain visible.

## Finding Format

Every finding must justify its cost with concrete codebase evidence (`file:line`):

```text
file:line -> problem -> cost (duplication/waste/maintenance) -> suggested fix | confidence: high/medium/low | risk: SAFE/CAREFUL/RISKY
```

Always check `git blame` and callers before flagging code for removal (Chesterton's Fence). Drop findings that cannot cite existing utilities or concrete costs.

## Angle 1 — Code Reuse

Search shared utilities, helpers, design tokens, and sibling modules for existing implementations the diff re-invented:
- Duplicated utility logic, manual path/string parsing, ad-hoc guards, or repeated CSS/token values.
- Cite the exact existing helper/token path (`file:line`) to reuse.

## Angle 2 — Code Quality

Flag structural clutter inside changed code:
- Redundant derived state, unnecessary caches, parameter sprawl, copy-paste-with-variation blocks, stringly-typed values where an enum/registry exists, 3+-level nested conditionals flattenable via early returns.
- Obvious filler comments restating code, unnecessary defensive checks on already-validated inputs, or unsafe type casts (`as any`).

## Angle 3 — Efficiency

Flag measurable runtime or reliability waste:
- Redundant computation, repeated file/IPC reads, N+1 loops, sequential execution of independent async work, blocking work on hot paths, TOCTOU pre-checks.
- Unbounded collections, missing listener/timer cleanup, closures unnecessarily retaining large scopes, or silent swallowed errors (`catch {}` without handling/logging).

## Angle 4 — Altitude (Wrong Abstraction Depth)

Detect shallow band-aids layered over shared infrastructure:
- Caller-specific special cases (`if (caller === X)`), symptom patches at one call site leaving sibling callers broken, workarounds stacked on workarounds, or flags added to dodge fixing a broken default.
- Distinguish intentional boundaries (compatibility shims, staged migrations, vendor isolation) via `git blame` and surrounding context.
- Tag deeper infrastructure fixes as `RISKY` with a clear follow-up proposal rather than silently rewriting shared internals during cleanup.
