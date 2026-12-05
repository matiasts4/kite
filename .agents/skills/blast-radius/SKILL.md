---
name: blast-radius
description: "Trigger: blast radius, what could this break, side effects, Risk item 3. Prove what a change can break beyond its diff with runnable checks."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load before closing a diff that touches shared helpers, IPC contracts, persisted state, or concurrency (`Risk: item 1, 3, or 4`), or whenever asked what a change could break.

## Hard Rules

- **Listing grep callers is never enough**: trace what symbol search misses—Rust/TypeScript JSON IPC shapes, persisted SQLite/JSON formats, React unmount/teardown timing, async races, feature flags, and downstream callers three hops away.
- **Prove the single safety fact**: identify the 1–2 concrete facts the change's safety relies on and advance each as far down the certainty ladder as cheap:
  1. Assertion only (worthless alone)
  2. Exact `file:line` or dependency source citation
  3. Step-by-step failure-path trace showing the bad state cannot reach
  4. Runnable test or probe script against real code that fails loud if wrong
  5. Live verification in the running desktop app
- **Never trust a convincing writeup**: if a safety fact stops below level 4, state where it stopped and mark it `UNPROVEN` (or `[NEEDS LOCAL VERIFICATION]` in cloud sandboxes).
- **Separate confirmed risks from cleared paths**: cite real `file:line` evidence (a search returning zero matches still counts as observed evidence); never invent callers or APIs.

## Decision Gates

| Situation | Action |
|---|---|
| Small change with shared helper or IPC wire format | Prove the core safety fact at level 4 with a focused Vitest/Cargo test or probe script. |
| Cross-boundary Rust (`src-tauri/`) <-> TS (`src/`) change | Inspect serialized field names, wrapper shape (`invokeCommand` vs `invokeFlatCommand`), and run `npm run verify:ipc`. |
| Wide or high-consequence diff | Pair with `.agents/skills/judgment-day/SKILL.md` for independent adversarial review. |
| Cloud sandbox without Rust/desktop runtime | Advance TypeScript facts to level 4; mark Rust/CDP checks `[NEEDS LOCAL VERIFICATION]`. |

## Execution Steps

1. Inspect the full diff (`git diff` + commits) including implicit behavior changes not spelled out on changed lines.
2. State the single fact (or two) that makes the change safe if true.
3. Inspect non-grep boundaries: IPC payloads, persisted schemas, lifecycle teardown, pinned dependency behavior, and indirect consumers.
4. Run a focused test or small script against the real code to prove or falsify the core safety fact.
5. Report confirmed risks (likelihood, impact, `file:line`, proof) separately from cleared checks.

## Output Contract

Return: **Behavior delta**, **Core safety fact** (ladder level 1–5 + runnable output or `UNPROVEN`), **Confirmed risks** (`file:line`, trigger, severity, proof), **Cleared checks**, and **Cheapest regression guard** to add before merge.

## References

- [../odd-workflow/references/odd-template.md](../odd-workflow/references/odd-template.md) — The 6 high-risk categories (`Risk: item 1–6`).
- [../judgment-day/SKILL.md](../judgment-day/SKILL.md) — Adversarial dual review with runnable proof.
