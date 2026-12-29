---
name: odd-workflow
description: "Trigger: ODD, odd/tasks, spec, feature plan, Risk line, task sizing. Execute Organic Driven Development and track features."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load at the start of any feature request, bugfix, architecture proposal, or change that inspects or edits code, docs, or `odd/tasks/*.md`.

## Hard Rules

- **Authorize first**: investigation, explanation, audit, review, and planning requests are read-only until change intent is explicit. If ambiguous, ask one focused question and remain read-only.
- **Grill before Tier 2/3 ODD**: for new features, UI/UX upgrades, or structural changes, run `grill-to-odd` first (1 fork per turn with concrete behavior options + recommendation) and slice `T#` into vertical tracer bullets sized for fresh subagent contexts; skip for obvious `Tier 1` fixes.
- **Explore before proposing**: inspect relevant code, `AGENTS.md`, and existing `odd/tasks/*.md` proportionately first.
- **Local-only ODDs & verbatim specs**: keep `odd/` gitignored so raw user prompts and detailed working specs stay local for agents without leaking into public git history; place concise public technical summaries in `docs/`. `## Specs` and `## Log` quote user strings, commands, and errors verbatim locally. Never invent unrequested features; mark assumptions explicitly.
- **Small vs Large**: never classify by counting files, lines, or tests. Classify as **large** only if resuming from original request + `git diff` alone would fail. Small tasks stay inline with no durable ODD file.
- **Sync ODD on follow-ups**: corrections to an existing feature append the user's words to `## Log`, update only affected `S#`, and reopen/add linked tasks in the same change.
- **Attack the premise**: if two fixes sharing one premise fail the same gate, stop, write the shared premise in one sentence, and test it directly before attempting another fix.
- **Fix root causes, not symptoms**: a defensive guard is only a fix when the state is legitimate; if the state should never exist, trace and fix what produced it, and revert any code added for a refuted hypothesis. Load `systematic-debugging` for non-trivial bugs (repro-first + Rule of Three).
- **Compound closeout on large ODDs**: when closing a large ODD, run a short `reflect` + `correct` check (proposing at most 1–2 durable skill/lint/test upgrades without noise).
- **Check off only verified truth**: mark `[x]` only after observing real checks; record skipped, blocked, or local-only checks honestly (`[NEEDS LOCAL VERIFICATION]` in cloud environments).
- **Agent Surface Impact**: changes touching agent MCP tools, prompt compilation (`agent_mind/`), autonomy/tool policies, routines, ESTOP/safety contracts, or core skills require an `Agent Impact:` line in the ODD (`none — <reason>` or concrete template/skill/reconciliation updates) and passing `npm run verify:agent-contracts`.
- **Risk line**: close every code change with `Risk: item N (reason)` or `Risk: none` per `references/odd-template.md`.

## Decision Gates

| Situation | Action |
|---|---|
| Read-only analysis / explanation / review | Inspect and report without modifying files. |
| Real unresolved product decision | Ask one focused question with recommended choice first; STOP and wait. |
| Small task (clear, low risk, resumable from diff) | Implement inline, test-first where applicable, close with `Risk:` line. |
| Large task | Create/update `odd/tasks/<slug>.md` BEFORE the first source edit. |
| Change alters agent MCP, `agent_mind/`, policies, routines, ESTOP, or core skills | Record `Agent Impact:` in ODD; when applicable, update bundled templates/skills + frontend parity, bump `AGENT_CONTRACT_VERSION` + Doctor rules, and run `npm run verify:agent-contracts`. |
| Change shares helpers/parsers/flags with sibling paths | Add regression coverage, run a differential check, and use `blast-radius` to prove the core safety fact before closing. |
| Two fixes sharing one premise fail the same gate | Stop patching; state the premise in one sentence and run a direct probe to falsify or confirm it first. |
| Running in cloud/browser IDE without local toolchain | Author specs, TypeScript/React changes, and Vitest tests; mark Rust/CDP checks `[NEEDS LOCAL VERIFICATION]`. |

## Execution Steps

1. Classify authorization (read-only vs authorized write).
2. Explore affected modules and existing ODD files.
3. Evaluate Task Size using [references/odd-template.md](references/odd-template.md); if large, create `odd/tasks/<slug>.md` in fixed section order (`Header -> ## Specs -> ## Tasks -> ## Log`).
4. Implement task by task (`RED` -> `GREEN` -> refactor while green).
5. Run proportionate verification (`tsc --noEmit`, `vitest run`, `cargo test`, or mark unavailable cloud checks clearly).
6. Update ODD checkboxes/log with observed command evidence and close with `Risk: item N (reason)` or `Risk: none`.

## Output Contract

Report: modified/created file paths, ODD tasks (`T#`) & specs (`S#`) covered, exact observed verification commands/results (or `[NEEDS LOCAL VERIFICATION]`), and final `Risk:` line.

## References

- [references/odd-template.md](references/odd-template.md) — Exact `odd/tasks/<slug>.md` schema, 6 high-risk categories, and test-first differential rule.
- [../grill-to-odd/SKILL.md](../grill-to-odd/SKILL.md) — Pre-ODD grilling with behavior options and vertical tracer-bullet slicing.
- [../systematic-debugging/SKILL.md](../systematic-debugging/SKILL.md) — Repro-first root-cause debugging and Rule of Three architecture brake.
