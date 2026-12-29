# Kite Code — Agent Guidelines

Kite Code is a focused desktop client for autonomous coding agents.

This document serves as the single source of truth for AI agents contributing code to this repository. Its rules prevent design drift, architectural fragmentation, and guesswork.

---

## 1. Visual Language & Corner Radius System

To maintain tight aesthetic cohesion across all desktop surfaces, Kite enforces a **4-tier semantic radius system** anchored in CSS variables and mapped directly in `tailwind.config.js`.

### The Radius Contract

| Semantic Tier | Token | Value | Tailwind Utilities | Primary Use Cases |
| :--- | :--- | :--- | :--- | :--- |
| **Micro** | `--vl-radius-xs` / `--vl-radius-sm` | **4px / 6px** | `rounded-xs`, `rounded-sm` | Checkboxes, keycap badges, micro-tags, chips, small pill labels. |
| **Control (Universal)** | `--control-radius` (`--vl-radius-md`) | **8px** | `rounded-control`, `rounded-md` | **All interactive elements**: Buttons (`.primary-button`, `.chrome-button`), inputs (`.ui-field`), select triggers, sidebar items, dropdown rows, segmented items. |
| **Container / Card** | `--card-radius` (`--vl-radius-lg`) | **12px** | `rounded-card`, `rounded-lg` | Surface cards (`.ui-card`), agent tiles, code preview blocks, panels, chat containers. |
| **Dialog / Overlay** | `--dialog-radius` (`--vl-radius-xl`) | **14px** | `rounded-dialog`, `rounded-xl` | Floating modals, dialog backdrops, overlay sheets, major drawers. |
| **Pill / Circle** | `--pill-radius` | **9999px / 50%** | `rounded-full`, `rounded-pill` | Avatars, status dots, toggle switches, stadium buttons. |

### Strict Rules for Agents

1. **NO Arbitrary Pixel Radii**:
   - ❌ Never write arbitrary ad-hoc values like `border-radius: 2px`, `3px`, `5px`, `7px`, `9px`, `10px` in CSS.
   - ❌ Never use inline arbitrary Tailwind classes like `rounded-[7px]` or `rounded-[10px]`.
   - ✅ Always use the semantic tokens (`var(--control-radius)`, `var(--card-radius)`, `var(--dialog-radius)`) or standard utilities (`rounded-control`, `rounded-card`, `rounded-dialog`, `rounded-md`, `rounded-lg`, `rounded-sm`, `rounded-full`).

2. **Optical Nesting (Concentric Borders)**:
   - When rendering simulated borders or inset rings using pseudo-elements (`before:` or `after:`), subtract `1px` so the inner line remains concentric and free of corner artifacts:
     ```css
     border-radius: var(--control-radius); /* 8px */
     /* Pseudo inner border */
     &::before {
       border-radius: calc(var(--control-radius) - 1px); /* 7px */
     }
     ```

---

## 2. Control Sizing & Height Standards

To prevent jarring height jumps when users navigate across lateral tabs and panels, interactive elements must adhere to the 3-tier control height standard:

| Control Tier | Token | Value | Applied To |
| :--- | :--- | :--- | :--- |
| **Standard (Default)** | `--vl-control-md` | **32px** | View header action buttons (`.primary-button`, `.tickets-new`), search fields (`.ui-field`, `.tickets-search`), select dropdown triggers. |
| **Compact (Dense)** | `--control-row` / `--vl-control-sm` | **28px / 26px** | Toolbar navigation buttons, address bar inputs, secondary action buttons, sidebar rows, filter chips. |
| **Hero / Large** | `--vl-control-lg` | **38px** | Prominent hero inputs, splash actions. |

### Strict Rules for Agents
- ❌ Never declare arbitrary ad-hoc inline heights like `height: 20px`, `22px`, `24px`, `30px`, `34px` for buttons or inputs.
- ✅ Always use standard 32px height for view header search inputs and primary action buttons.
- ✅ Always use 26px or 28px for compact toolbar icon buttons.

---

## 3. Protected Zones (Do Not Alter)

- **Full-Height 3-Column Shell Chrome & Bottom Telemetry StatusBar** (builder-authorized replacement of the legacy `40px` `TitleBar` + `Code | Thread` stadium mode toggle, tracked in `odd/tasks/shell-chrome-and-bottom-statusbar.md`):
  - All 3 columns rise flush to `y = 0` aligned along the shared `36px` top band (`--chrome-band-height: 36px`): the Left Sidebar `SidebarTopChrome` stays seamless (no hard bottom border above `Search threads`); active non-composed thread views omit `CenterShellHeader` (`data-thread-top-chrome="true"`) so `SingleThreadHeader` rises directly to `y = 0` with drag region and collapsed-sidebar/caption insets; non-thread and composed views render `<CenterShellHeader />`; and `DockTabBar` owns the right `36px` band.
  - Native Windows/Linux window controls live in `<WindowCaptionOverlay />` (`src/components/chrome/WindowCaptionOverlay.tsx`, `138px x 36px`, `z-index: 60`, `null` on macOS) and every top-right column header MUST respect `--window-controls-inset` / `--center-caption-inset` so interactive controls never collide with caption buttons.
  - The `26px` bottom `<StatusBar />` (`src/components/status-bar/StatusBar.tsx`) hosts mini-mods on the bottom-left and groups multi-provider quotas, context ring, hosts, compact borderless system resources, Argos Orb, Notification Bell, and agent updates together on the bottom-right with upward-opening popovers (`placement="top"`). Do not reintroduce a dedicated `40px` top bar, rigid `Code | Thread` switcher, or bottom-bar floating terminal trigger without explicit authorization.

---

## 4. Architecture & Task Discipline

1. **Local-Only ODD Specs (`odd/` & `.kite/tasks/` — Gitignored)**:
   - Working ODD specifications live locally under `odd/tasks/<slug>.md` (plus `odd/ROADMAP.md` and `.kite/tasks/<slug>.md`), and the entire `odd/` directory is **gitignored** so raw developer prompts and internal working logs stay private on the local machine and are NEVER committed or pushed to public GitHub repositories.
   - Public-facing technical summaries, architecture guides, and protocol contracts live strictly under `docs/` in clean English.
   - A correction that belongs to an existing local ODD updates that document in the same change: append the user's words to `## Log`, rewrite the affected `S#`, and reopen or add the linked task. Do not leave the fix floating only in code.
2. **Quality Verification & Tiered Delivery Gate**:
   - Follow `.agents/skills/kite-delivery-loop/SKILL.md` proportionally to change scope:
     - **Tier 1 (Micro / Non-Visual)** — copy, static assets/wallpapers, unit tests, pure logic with no layout or IPC changes: run `npm run verify:gate -- --tier micro` (or `verify:gate:fast` when only non-UI/test files changed). Zero E2E and zero Verifier subagent; `PASS` closes the ODD task `[x]`.
     - **Tier 2 (Scoped Visual)** — bounded visual/CSS/state fix in 1 view/component with no shell/cross-view impact and `Risk: none`: run `npm run verify:gate -- --tier scoped --spec <slug>` and inspect the 1–2 relevant PNGs **inline** (no separate Verifier subagent).
     - **Tier 3 (Large / Feature / Structural UI or IPC)** — new feature/view, shell/multi-view layout change, new/changed IPC, or `Risk: item 1–6`: run full 4-lane flow (**Proposer** -> **Builder** -> **Automated Gate** `npm run verify:gate` -> **Independent QA & Visual Verifier** inspecting `1366x840` and `960x680` CDP PNGs).
   - Run `npm run verify:ipc` and `npm run verify:design` (included automatically inside `verify:gate`) to enforce real Rust `generate_handler![]` parity, design tokens, zero silent IPC `catch {}` blocks, and the `<= 1,000`-line module ratchet (`max-file-lines`).
   - Never mark a Tier 2/3 ODD verification task `[x]` if `verify:gate` returned `FAILED`, `INCOMPLETE` (`--skip-e2e`), or `FAST_ONLY`.
   - **Build / Release Separation**: Routine local iterations use `npm run update:fast` or `npm run release:fast`; packaging (`npm run release`, `release:fast`, `build:installer`, `update`) runs unit tests + build (or `--skip-tests` when tests just passed with no edits since) and **never** re-runs Desktop CDP E2E or Independent Verifier for already-verified ODD work. Reserve `--profile full` for manual milestone/pre-major audits only.
   - **Public Release Cadence (GitHub Releases)**: Routine docs, tests, or minor incremental pushes to `main` do **not** require cutting a binary release on every push. However, whenever user-facing code or product milestones are pushed to public `main` (`matiasts4/kite` or `matiasts4/kite-ctx`), check whether `origin/main` is ahead of the latest published GitHub Release tag (`git describe --tags --abbrev=0 origin/main`) and explicitly flag/track **Pending Public Release** in the closeout summary or active ODD so installers stay current. Because `kitecode.dev` syncs directly from GitHub `/releases/latest`, publishing a GitHub Release (`scripts/release.mjs --channel=public --github` or `kite-ctx` tag push) updates public download links automatically without editing the website.
   - For real desktop UI, streaming, orchestration, and layout verification over CDP, run `npm run verify:desktop:e2e` (see [docs/qa/catalog.md](docs/qa/catalog.md) and local skill `kite-desktop-qa`).
   - Before any commit or push, run `node .kite/sanitizer/audit-references.mjs --check`.
3. **Matching another product**:
   - Write gate: inventory the source as a person and as an agent before any code. Cover how the feature is delivered, how it is read, how it is shown, CLI, flags, env gates, instruction/skill loading, engines, lifecycle, panes, persistence, and every other user-visible behavior of the requested feature.
   - A missing instruction channel, environment gate, skill-file install, or presentation detail is a missed feature.
   - Discovery before specs: suggest every copyable part with its behavior and look, confirm totality, then land detailed `S#` on the ODD. Do not implement one slice as the whole feature.
   - Public `docs/`, UI copy, source comments, and commit messages stay product-focused and never name external source products or include AI `Co-authored-by:` trailers. Working ODD specs live locally in gitignored `odd/tasks/` and `.kite/tasks/`.
   - Follow `.agents/skills/port-from-product/SKILL.md` when triggered.
4. **Manual QA Task Handoff (Key Areas)**:
   - For changes touching **Voice Mode**, **Zed / SETH Assistant**, or **Agent / Orchestration**, follow `.agents/skills/qa-task-handoff/SKILL.md`: propose **one consolidated verification task** in **Kite Tasks** (with `oddPath`, `sourceAgent`, and `sourceThreadId` traceability) at closeout and wait for user confirmation unless explicitly requested.
5. **Windows Subprocess & Test Hygiene (Zero Console Popups)**:
   - **Rust (prod & `#[cfg(test)]`)**: never call raw `Command::new(...)`; use `crate::hidden_exec::hidden_command(...)` (`kite-code`), `kite_ctx::hidden_command(...)` (`kite-ctx`), or `crate::git::run_git(...)`. Enforced mechanically by `verify:design` (`no-unhidden-rust-command`).
   - **Node scripts (`scripts/`, `video/scripts/`, `.kite/`)**: always pass `windowsHide: true` on `spawn`/`spawnSync`/`exec`/`execSync`/`execFile`/`execFileSync`. Enforced mechanically by `verify:design` (`no-unhidden-node-spawn`).
   - **Ad-hoc shell commands**: before invoking `agy.exe` directly from PowerShell/shell, set `$env:AGY_CLI_DISABLE_AUTO_UPDATE = "true"` (and `CreateNoWindow = $true` when using `ProcessStartInfo`) so `agy --bg-updater` never triggers a Windows Console Delegation flash.
6. **Swarm & Multi-Agent Test Hygiene**:
   - Swarm workers, reviewers, and commit runs MUST NOT run `cargo test --workspace` or unfiltered `cargo test` on the `kite-code` monolith.
   - **Never override `CARGO_TARGET_DIR` / `--target-dir`, wrap `cargo` with `vcvars64.bat`, or run raw `vitest related` / unfiltered worker `vitest run`** (enforced mechanically by `kite-ctx` `PreToolUse`, alongside `verify:design`/`quality.test.mjs` guardrails for `vite.config.ts` Node defaults, `public/` asset budgets, Cargo `[workspace.dependencies]` parity, zero-Tauri monolith modules, and zero-`RUSTFLAGS` warning ratchets). On Windows, if `cargo` or `vitest` hits sandbox denials (`os error 5`, `kernel32.lib`, `@canto-ui` unresolved), re-run immediately with `BypassSandbox: true` using the inherited warm `CARGO_TARGET_DIR`.
   - **Wave-boundary monolith verification**: When multiple subagents edit `kite-code` (`src-tauri/src/`) in parallel, workers edit and verify only standalone workspace crates (`-p <crate>`) or scoped TS/Vitest (`npx vitest run <file>`); run **one** batched `cargo check --manifest-path src-tauri/Cargo.toml --bins` and **one** batched `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 <mod1>:: <mod2>::` at wave close instead of N contending `jobs=2` monolith builds.
   - NEVER pass `--no-default-features` on `kite-code` (default features are already `[]` for dev/test so `cargo check`, `cargo test`, `npm run app`, and E2E share one warm debug cache; release bundles pass `--features custom-protocol`).
   - Defer full `tsc --noEmit` and `npm run verify:gate` to the post-merge coordinator or Sentinel verifier.
7. **Agent Surface Impact & Reconciliation**:
   - Whenever a feature or fix alters agent MCP tools (`src-tauri/src/dispatch/mcp.rs`), prompt compilation (`src-tauri/src/agent_mind/`), autonomy/tool policies (`src-tauri/src/agents.rs`), routine modes/cadences (`src-tauri/src/routines.rs`), ESTOP/safety contracts (`src-tauri/src/estop.rs`), or core agent skills (`.agents/skills/`), the ODD MUST include an `Agent Impact:` line (either detailing template/skill/migration updates or stating `Agent Impact: none — <reason>`).
   - When `Agent Impact` applies: update `BUNDLED_SKILLS`, `STARTERS`, and `AGENT_TEMPLATES` (`src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_mind/types.rs`) + full frontend catalog parity (`src/components/views/agents/agentTemplatesCatalog.ts`, `agentPresets.ts`), bump `AGENT_CONTRACT_VERSION` in `src-tauri/src/agent_reconcile.rs` (plus add/update 3-way reconciliation and Agent Doctor rules), and run `npm run verify:agent-contracts` (enforced inside `npm run verify:gate`).

---

## 5. Repository Architecture & Environment Boundary

| Path | Ownership & Purpose |
| :--- | :--- |
| `src/` | React 18 + TypeScript + Vite frontend (`App.tsx`, `views/chat`, `views/agents`, `views/subagents`, `views/diffs`, `views/settings`, `sidebar/`, `lib/operator/`, `motion/`). |
| `src-tauri/src/` | Rust / Tauri 2 native backend (`chat/`, `acp/`, `agent_mind/`, `agents.rs`, `dispatch/`, `dispatch_wire/`, `persist.rs`, `operator_runtime.rs`, `terminal/`, `vt_engine/`). |
| `src-tauri/crates/kite-ctx/` | Standalone pure-Rust context optimization crate (`lossless`, `cmd_filters`, `crusher`, `ccr_store`, `read_cache`, `shared_ctx`, `kv_aligner`, `ledger`, `hooks`). |
| `src-tauri/crates/kite-{cli,dispatch-core,odd}/` | Standalone zero-Tauri companion CLI (`-p kite-cli --bin kite`), dispatch primitives/CLI parser (`kite-dispatch-core`), and ODD spec parser/store (`kite-odd`). |
| `odd/tasks/*.md` *(local / gitignored)* | Local-only Organic Driven Development (ODD) feature specs (`Header -> ## Specs -> ## Tasks -> ## Log`) kept out of public git history. |
| `docs/` | Public English documentation index (`docs/README.md`), architecture, release guides, benchmarks, and protocol specs. |
| `.agents/skills/` | Portable LLM-first runtime skill contracts shared across local agents and GitHub-synced cloud environments. |
| `scripts/e2e/` | Playwright CDP verification specs against real Windows Tauri WebView2 builds (`npm run verify:desktop:e2e`). |
| `scripts/quality/` | Config-driven reusable quality gate (`gate.config.json`, `verify-ipc.mjs`, `verify-design.mjs`, `verify-gate.mjs`). |

### Cloud / Browser Sandboxes (e.g., Google AI Studio Build) vs Local Machine
- **Supported in browser/cloud sandboxes**: Reading repo files and `.agents/skills/`, authoring/updating `odd/tasks/*.md` specs and `docs/`, React/CSS/TypeScript edits, `npx tsc --noEmit`, `npx vitest run`, and Vite builds when Node deps are present.
- **Local-only (mark `[NEEDS LOCAL VERIFICATION]` if working from cloud)**: Rust/Cargo (`cargo test --manifest-path src-tauri/Cargo.toml --workspace`), Tauri native desktop CDP tests (`npm run verify:desktop:e2e`), Windows process/Job Object checks, local Kite Unified Memory/CodeGraph tools, and `node .kite/sanitizer/audit-references.mjs --check`.

---

## 6. Portable Agent Skills Registry (`.agents/skills/`)

Before executing matching work, read the full `SKILL.md` file rather than guessing from memory:

| Skill | Trigger / When to Load | Path |
| :--- | :--- | :--- |
| `odd-workflow` | ODD specs, task sizing, `Risk:` lines, RED/GREEN test-first workflow, requirement sync | [`.agents/skills/odd-workflow/SKILL.md`](.agents/skills/odd-workflow/SKILL.md) |
| `grill-to-odd` | Pre-ODD ideation, grilling with behavior options + tradeoffs, vertical tracer-bullet slicing | [`.agents/skills/grill-to-odd/SKILL.md`](.agents/skills/grill-to-odd/SKILL.md) |
| `systematic-debugging` | Repro-first root-cause debugging, tight feedback loops, Rule of Three architecture brake | [`.agents/skills/systematic-debugging/SKILL.md`](.agents/skills/systematic-debugging/SKILL.md) |
| `simplify-code` | Pre-review 4-angle diff cleanup (`Reuse`, `Quality`, `Efficiency`, `Altitude`) by risk tier | [`.agents/skills/simplify-code/SKILL.md`](.agents/skills/simplify-code/SKILL.md) |
| `exploratory-qa` | Live zero-noise dogfooding over Kite Desktop CDP or Kite Browser with visual/log evidence | [`.agents/skills/exploratory-qa/SKILL.md`](.agents/skills/exploratory-qa/SKILL.md) |
| `work-unit-commits` | Splitting changes into commits, Conventional Commits, PR slices, clean commit hygiene | [`.agents/skills/work-unit-commits/SKILL.md`](.agents/skills/work-unit-commits/SKILL.md) |
| `judgment-day` | Explicit adversarial/dual review (`judgment day`, `juzgar`, blind pre-release diff audit) | [`.agents/skills/judgment-day/SKILL.md`](.agents/skills/judgment-day/SKILL.md) |
| `port-from-product` | Feature parity requests (`copy from`, `match`, `parity`, `port`) and full surface inventories | [`.agents/skills/port-from-product/SKILL.md`](.agents/skills/port-from-product/SKILL.md) |
| `cognitive-doc-design` | Writing or refactoring guides, READMEs, RFCs, or review docs with low cognitive load | [`.agents/skills/cognitive-doc-design/SKILL.md`](.agents/skills/cognitive-doc-design/SKILL.md) |
| `kite-delivery-loop` | Feature proposals, UI slices, `verify:gate`, Tier 1/2/3 verification, release separation | [`.agents/skills/kite-delivery-loop/SKILL.md`](.agents/skills/kite-delivery-loop/SKILL.md) |
| `kite-desktop-qa` | Desktop E2E, Tauri CDP verification, layout matrix, and sabotage fault checks | [`.agents/skills/kite-desktop-qa/SKILL.md`](.agents/skills/kite-desktop-qa/SKILL.md) |
| `qa-task-handoff` | QA task, manual test, testeo pendiente, crear en Tasks for Voice Mode, Zed/SETH, and Agent | [`.agents/skills/qa-task-handoff/SKILL.md`](.agents/skills/qa-task-handoff/SKILL.md) |
| `blast-radius` | Side-effect analysis beyond the diff (`Risk: item 3/4`), safety-fact proof ladder | [`.agents/skills/blast-radius/SKILL.md`](.agents/skills/blast-radius/SKILL.md) |
| `correct` | Escalating recurring agent mistakes into types, `scripts/quality/` lints, or tests | [`.agents/skills/correct/SKILL.md`](.agents/skills/correct/SKILL.md) |
| `benchmark-checklist` | Vetting performance numbers (limiter, tuning, errors, alternating A/B runs) | [`.agents/skills/benchmark-checklist/SKILL.md`](.agents/skills/benchmark-checklist/SKILL.md) |
| `reflect` | Auditing active session transcripts for durable skill edits or structural backlog items | [`.agents/skills/reflect/SKILL.md`](.agents/skills/reflect/SKILL.md) |
| `skill-creator` | Creating or updating skills inside `.agents/skills/` | [`.agents/skills/skill-creator/SKILL.md`](.agents/skills/skill-creator/SKILL.md) |
