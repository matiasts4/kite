---
name: grill-to-odd
description: "Trigger: new feature, UI/UX upgrade, grill, brainstorm, spec, ODD ideation. Align behavior options before drafting vertical ODD slices."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load automatically before drafting an ODD or editing code for any new feature, UI/UX upgrade, or structural change (`Tier 2/3`), or when the user asks to brainstorm, grill, or land an idea. Skip for obvious `Tier 1` micro-fixes (copy edits, single-cause bugfixes, pure test additions).

## Hard Rules

- **Explore silently first**: inspect relevant code, active `odd/tasks/*.md`, and project memory (`kite_memory` / Kite Unified Memory) before asking anything; never edit source files during grilling.
- **No answerable questions**: resolve codebase facts yourself; ask the user only about genuine product, UX, behavior, or architectural forks.
- **One fork per turn**: keep alignment tight (typically 1–3 rounds, up to 4 for major architecture). Present 2–3 concrete behavior options with concise tradeoffs, place the recommended option first, then stop and wait.
- **Vertical tracer-bullet slicing**: split ODD tasks (`T#`) into narrow, end-to-end verifiable slices that each fit inside one fresh subagent context window. Never slice horizontally (all schema -> all backend -> all UI -> all tests).
- **Explicit boundaries**: record verbatim user intent, non-goals, protected zones, `Agent Impact`, `Risk:` categories, and deterministic proof commands before coding starts.

## Decision Gates

| Situation | Action |
|---|---|
| Obvious `Tier 1` tweak (copy, isolated fix, tests) | Skip grilling; execute directly under `odd-workflow`. |
| Unresolved UX, behavior, or scope fork (`Tier 2/3`) | Present 2–3 concrete options (recommended first) with tradeoffs; stop and wait. |
| All forks resolved and user approves | Write/update `odd/tasks/<slug>.md` with verbatim `S#` specs and vertical `T#` slices. |
| Project has no `odd/tasks/` directory | Output the same vertical slice spec in chat (or the repo's spec convention) before coding. |
| Prior decision or calibration exists in memory | Ground proposals in those invariants; surface conflicts explicitly instead of overwriting them. |

## Execution Steps

1. Silently read affected modules, active specs (`odd/tasks/*.md`), and project memory (`kite_memory` / Kite Unified Memory).
2. List the real unresolved product/UX/architecture forks and rank by blast radius.
3. Run focused grilling turns (1 fork per turn, 2–3 options with tradeoffs + recommendation) until behavior, non-goals, and verification criteria are locked.
4. Draft the ODD (`Header -> ## Specs -> ## Tasks -> ## Log`) where each `T#` is a vertical tracer bullet tagged with its linked `S#`, execution route (`inline` or fresh subagent role), `Risk:`, and deterministic check.
5. Wait for explicit authorization before starting implementation.

## Output Contract

- **During grilling**: 2–3 lines of grounded context + one focused decision fork with options, tradeoffs, and recommendation.
- **At spec handoff**: ODD locator (or vertical spec), numbered `S#`, vertical `T#` slices sized for fresh contexts, non-goals, and exact verification commands.

## References

- `odd-workflow` — Canonical ODD schema (`Header -> ## Specs -> ## Tasks -> ## Log`), `Risk:` categories, and verbatim spec rules.
- `kite-delivery-loop` — Tier 1/2/3 verification calibration and Proposer slice contract.
