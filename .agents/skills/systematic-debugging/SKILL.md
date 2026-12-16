---
name: systematic-debugging
description: "Trigger: bug, flaky test, crash, unexpected behavior, root cause, debug, regression. Enforce repro-first root-cause debugging and Rule of Three."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load before patching any non-trivial bug, test failure, crash, runtime regression, build error, or whenever a first quick fix fails to resolve the symptom.

## Hard Rules

- **No fix without root cause**: never guess-and-patch symptoms or change multiple unrelated variables in one edit.
- **Tight feedback loop first**: before broad edits, establish one fast, deterministic command (targeted Vitest/Cargo test, CLI probe, or CDP spec) that fails RED on the exact user symptom and passes GREEN only when fixed.
- **Minimize and trace upstream**: shrink the repro to its smallest failing case and trace bad state upstream (`git diff`, `git log`, CodeGraph) to the producing boundary.
- **One minimal probe at a time**: rank 2–4 falsifiable hypotheses and test the cheapest/most likely first; tag any temporary log (`[DEBUG-<tag>]`) and remove all of it before finishing.
- **Rule of Three (architecture brake)**: if 2 fixes sharing one premise fail, stop and test the premise directly; if 3 fixes fail or each fix shifts the symptom elsewhere, STOP and discuss the underlying architecture with the user before attempting fix #4.
- **Pin with a regression test**: convert the minimal repro into a permanent test observed RED before the fix and GREEN after.

## Decision Gates

| Situation | Action |
|---|---|
| Reproducible in one deterministic command | Confirm RED, trace upstream to root cause, add regression test, apply single minimal fix, verify GREEN. |
| Flaky / intermittent failure | Increase repro rate first (repeat N times, pin time/FS/state) before editing production code. |
| Multi-layer bug (UI -> IPC -> backend -> storage) | Instrument boundary inputs/outputs once to isolate the exact failing layer before fixing. |
| 3 failed fix attempts or spreading regressions | Stop patching; report architectural root diagnosis to the user and await direction. |
| Large multi-module trace | Delegate read-only root-cause forensics to a fresh `debugger` or `analyst` subagent with error, paths, and repro command. |

## Execution Steps

1. Read the full error/stack trace and inspect recent changes (`git diff`, `git log --oneline -10`).
2. Construct and run a tight RED repro command proving the exact symptom.
3. Trace data flow upstream across component boundaries and compare against working sibling code to form ranked falsifiable hypotheses.
4. Confirm root cause with minimal probing; write or preserve the RED regression test.
5. Apply one focused root-cause fix (zero bundled refactors), remove temporary debug logs, verify GREEN plus sibling regression checks, and close with a `Risk:` line.

## Output Contract

Return exact repro command (observed RED), verified root cause (`file:line`), regression test added, minimal fix applied, observed GREEN verification, and `Risk:` line.

## References

- `odd-workflow` — Attack-the-premise, root-cause discipline, and test-first differential checks.
- `blast-radius` — Runnable safety-fact proof when a fix touches shared helpers or contracts.
- `correct` — Escalate recurring bug classes into types, lints, or automated quality checks.
