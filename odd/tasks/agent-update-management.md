# Agent Update Detection & Lifecycle Management — Specification

Objective: Provide real-time agent version detection, non-intrusive update notification, and in-place background updates/installations across Kite Code desktop surfaces by augmenting existing provider configuration interfaces without creating redundant surfaces.
Branch: `feat/ui-composer` (or feature branch `feat/agent-update-management`).
Delivery: `ask-on-risk`; review boundaries defined below. Test runners: `npx vitest run` (`npm test`) for frontend and `cargo test` in `src-tauri` for Rust.

---

## 1. Context & Architectural Principles

Kite Code orchestrates multiple AI coding engines (such as Antigravity `agy`, Claude Code, OpenAI Codex, OpenCode, Google Gemini, Grok, Kimi, etc.). Upstream CLI releases occur frequently, delivering new capabilities, bug fixes, and revised communication protocols.

### 1.1 Guiding Principles
1. **Zero Redundancy (Reuse Existing Surfaces)**:
   - Kite already has a comprehensive configuration interface under **Settings > Cuentas y Proveedores** (`src/components/views/settings/QuotasTab.tsx` and `src/components/quota/ProviderConnectionPanel.tsx`), which already detects sessions, lists supported providers, and manages credentials.
   - We do **not** build an isolated duplicate modal catalog. Instead, version status and update/install capabilities are embedded directly into the existing provider cards and connection panels.
2. **Leverage Existing Detection Infrastructures**:
   - Kite already maintains binary path discovery (`engine_installed`, `resolve_engine_program` in `src-tauri/src/terminal.rs`) and CLI session detection (`listDetectedCliAccounts`, `detectAllProviderSessions`).
   - We enrich this existing detection with semantic version extraction (`--version`) and remote registry comparison.
3. **Non-Intrusive Quick Access**:
   - Avoid floating modals or intrusive overlays in the workspace.
   - Provide a discrete, lightweight top-bar instrument in `TitleBar.tsx` for quick 1-click updates of outdated tools, linked to the existing Settings view for in-depth configuration.

---

## 2. Product Decisions & User Experience

Kite implements a unified, non-redundant lifecycle flow across two complementary touchpoints:

### 2.1 Top-Bar Quick Instrument (`AgentUpdatesBadge` & `AgentUpdatesPopover`)
- **Location**: In the TitleBar trailing instrument slot (`src/components/TitleBar.tsx`), right beside `SystemResourceBadge` and `SubscriptionQuotaBadge`.
- **Badge Behavior**:
  - **Quiescent State**: When all installed agents are up-to-date (or 0 updates are pending), the badge is collapsed/hidden, preserving a pristine top bar.
  - **Update Available**: When one or more installed engines have updates, an animated compact pill displays the update glyph (`⬆`) and count (e.g. `⬆ 2`).
  - Standard compact control height (`28px` / `--control-row`), radius `--control-radius` (`8px` / `rounded-control`).
- **Popover (`AgentUpdatesPopover`)**:
  - Clicking the badge opens a lightweight anchored popover.
  - Displays **only installed engines that are outdated**, allowing the developer to update immediately without leaving their active task.
  - Each item shows: brand logo (`BrandLogo`), engine name, version transition (`v0.2.29 → v0.2.32`), and an **"Actualizar"** button.
  - Clicking "Actualizar" triggers the update silently in the background, showing an in-place spinner until completed.
  - **Footer Action**: *"Configuración de proveedores y agentes →"*, which triggers `openSettingsTab('quotas', providerId)` to navigate directly to the existing configuration panel.

### 2.2 Augmenting the Existing Provider Configuration Surface (`ProviderConnectionPanel`)
Instead of duplicating provider cards in a new modal, the existing **Cuentas y Proveedores** view is upgraded:

1. **Provider List Overview (`src/components/views/settings/QuotasTab.tsx`)**:
   - In the provider navigation list, providers with an available update display an amber update indicator tag (`Actualizar`) alongside their quota badge.
2. **Connection Panel CLI Tab (`src/components/quota/ProviderConnectionPanel.tsx`)**:
   - Directly under the session status header, a new **Lifecycle & Version Card** is integrated:
     - **Estado: Desactualizado**:
       - Displays: `Versión instalada: v0.2.29` · `Última disponible: v0.2.32`.
       - Primary Action: **"Actualizar agente"** button that executes the update command in the background.
       - Secondary Action: *"Copiar comando de actualización"* (e.g. `claude update`, `agy update`, `npm i -g ...`).
     - **Estado: Al día**:
       - Displays: `Versión instalada: v0.2.32 (Al día)` with a subtle green verification dot.
       - Action: *"Revisar actualizaciones"* (fuerza reprobación de la versión remota).
     - **Estado: No instalado**:
       - Displays: `No se detectó el binario en el sistema`.
       - Primary Action: **"Instalar CLI / Agente"** button with automatic background execution.
       - Secondary Action: *"Ver instrucciones de instalación manual"*.

### 2.3 Silent Background Tool Runner (Tauri Backend)
- Executes update and install commands in the background without launching visible terminal windows (`CREATE_NO_WINDOW` on Windows / background process on Unix).
- Emits progress events over Tauri IPC (`agent:tool-job-changed`).
- In-memory registry cache (TTL: 60 minutes) to prevent redundant network requests.
- Automatically reprobes local versions and invalidates cache when an update finishes.

---

## 3. Data Contracts & IPC Schema

### 3.1 Shared TypeScript Models (`src/types/agentUpdates.ts`)

```typescript
export type AgentLifecycleState = 'outdated' | 'up_to_date' | 'not_installed' | 'unknown';

export interface AgentUpdateAdvisory {
  engine: string;
  displayName: string;
  state: AgentLifecycleState;
  currentVersion: string | null;
  latestVersion: string | null;
  updateCommand: string;
  installCommand?: string;
  binaryPath?: string | null;
  checkedAtUnixMs: number;
}

export interface AgentUpdatesSummary {
  totalSupported: number;
  installedCount: number;
  outdatedCount: number;
  advisories: Record<string, AgentUpdateAdvisory>; // keyed by engine/provider id
  lastCheckedUnixMs: number;
}

export type ToolJobStatus = 'pending' | 'running' | 'succeeded' | 'failed';

export interface ToolJobProgress {
  jobId: string;
  engine: string;
  action: 'update' | 'install';
  status: ToolJobStatus;
  percent?: number | null;
  lastLine?: string | null;
  error?: string | null;
  startedAtUnixMs: number;
  finishedAtUnixMs?: number | null;
}
```

### 3.2 Backend Tauri Commands (`src-tauri/src/agent_maintenance.rs`)

1. `get_agent_updates_summary(force_refresh: Option<bool>) -> Result<AgentUpdatesSummary, String>`
   - Inspects existing `engine_installed()` and `resolve_engine_program()`.
   - Runs fast local version probe (`--version`) with timeouts (<2s).
   - Fetches registry latest versions (cached for 60 min).
   - Returns full map of advisories keyed by provider/engine ID (`antigravity`, `claude`, `codex`, `gemini`, `opencode`, `grok`, etc.).
2. `start_agent_tool_job(engine: String, action: String) -> Result<ToolJobProgress, String>`
   - Spawns background process with hidden window executing the update/install command.
3. `get_active_agent_tool_jobs() -> Vec<ToolJobProgress>`
   - Returns currently running or recent jobs.

---

## 4. Behavioral Contracts (`WHEN ... THEN ...`)

### 4.1 Background Version Probing & TTL
- `WHEN` Kite starts or a periodic timer triggers (every 60 min):
  - `THEN` the backend checks local versions of all supported installed CLIs.
  - `THEN` remote versions are resolved from cache or fetched from official registries (npm registry, GitHub release manifests, agy release endpoints).
  - `THEN` advisories are updated in the in-memory cache and broadcast to frontend subscribers.

### 4.2 Top Bar Instrument Behavior
- `WHEN` all installed engines are up to date (`outdatedCount === 0`):
  - `THEN` `AgentUpdatesBadge` in `TitleBar.tsx` remains completely hidden, leaving the top bar clean.
- `WHEN` at least one installed engine is outdated (`outdatedCount > 0`):
  - `THEN` `AgentUpdatesBadge` is rendered showing `⬆ <count>`.
  - `THEN` clicking the badge opens `AgentUpdatesPopover` anchored to the button.

### 4.3 Quick Update from Popover
- `WHEN` the user clicks "Actualizar" on an outdated agent row in `AgentUpdatesPopover`:
  - `THEN` Kite initiates `start_agent_tool_job(engine, "update")`.
  - `THEN` the button reflects active loading state without closing the popover or disrupting open editors.
  - `THEN` upon exit code 0, the advisory updates to `up_to_date`, the badge counter decrements, and a temporary success checkmark is shown.

### 4.4 Navigation to Existing Provider Settings
- `WHEN` the user clicks *"Configuración de proveedores y agentes →"* in the popover or clicks an update badge in `QuotasTab`:
  - `THEN` Kite dispatches `openSettingsTab('quotas', providerId)`.
  - `THEN` Kite opens the existing **Cuentas y Proveedores** settings view with the selected provider active.
  - `THEN` `ProviderConnectionPanel` highlights the CLI tab with version details, upgrade notes, and the **"Actualizar agente"** button.

### 4.5 In-Place Installation of Missing Agents
- `WHEN` viewing an uninstalled provider in `ProviderConnectionPanel`:
  - `THEN` the panel displays status *"No instalado"* and an **"Instalar CLI"** button.
  - `THEN` clicking "Instalar CLI" triggers the official background installer, verifying PATH discovery upon completion.

---

## 5. Visual Language & Token Compliance

In strict compliance with `AGENTS.md`:
- **Corner Radii**:
  - Buttons, inputs, badge rows: `var(--control-radius)` (`8px` / `rounded-control`).
  - Popover surfaces and cards: `var(--card-radius)` (`12px` / `rounded-card`).
  - Concentric pseudo-borders: subtract 1px (`calc(var(--control-radius) - 1px)`).
- **Heights**:
  - TitleBar compact badge: `var(--control-row)` (`28px`).
  - Standard action buttons in `ProviderConnectionPanel`: `var(--vl-control-md)` (`32px`).
- **Protected Zones**:
  - Do **not** alter the stadium pill toggle in `TitleBar.tsx` (`mode-toggle--stadium`) or its motion indicator.

---

## 6. Implementation Slices

### Slice 1: Rust Backend Service (`src-tauri/src/agent_maintenance.rs`)
- Local CLI version discovery (`read_installed_version` via `--version` on resolved program paths).
- Remote registry query with 60-minute TTL cache (`npm registry`, `agy manifest`, etc.).
- Semver comparator and advisory generator (`AgentUpdateAdvisory`).
- Background job executor with hidden process creation (`CREATE_NO_WINDOW` on Windows).
- Expose Tauri commands: `get_agent_updates_summary`, `start_agent_tool_job`, `get_active_agent_tool_jobs`.

### Slice 2: Frontend State Management (`src/lib/agentUpdates.ts`)
- TypeScript types and IPC invokers.
- Reactive manager/hook (`useAgentUpdates`) with periodic polling and cache invalidation.
- Event listener for live job progress (`agent:tool-job-changed`).

### Slice 3: Top Bar Quick Instrument (`AgentUpdatesBadge.tsx` & `AgentUpdatesPopover.tsx`)
- Embed `AgentUpdatesBadge` in `TitleBar.tsx` trailing slot.
- Implement `AgentUpdatesPopover` with motion presence tokens.
- Add footer navigation via `openSettingsTab('quotas', providerId)`.

### Slice 4: Augment Existing Provider Surface (`ProviderConnectionPanel.tsx` & `QuotasTab.tsx`)
- In `src/components/quota/ProviderConnectionPanel.tsx`, add the version & lifecycle block in the CLI tab:
  - Version comparison (`v0.2.29 → v0.2.32`).
  - "Actualizar agente" button with inline progress.
  - "Instalar agente" button when `state === 'not_installed'`.
- In `src/components/views/settings/QuotasTab.tsx`, add the subtle update indicator badge in the provider list sidebar.

### Slice 5: Quality Verification & Audit
- Unit tests: `src/components/quota/ProviderConnectionPanel.test.tsx` and `src/components/updates/AgentUpdatesBadge.test.tsx`.
- Rust tests in `src-tauri` for semver comparison and command resolution.
- Sanitizer audit: `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

- **S1 — Direct executable resolution & PATH resilience for agent update/install jobs**:
  - Verbatim:
    > "verifica el porque en la parte de actualizacion cuando le doy en actualizar antigravity no lo hace"
  - Behavior:
    - `execute_tool_job_background` in `src-tauri/src/agent_maintenance.rs` resolves the target binary via `terminal::resolve_engine_program`, `terminal::where_program`, and `terminal::known_program_path` (supporting `.exe`, `.cmd`/`.bat`, `.ps1` on Windows and direct binary execution without relying on `cmd.exe /c` resolving `PATH`) and compacts/deduplicates child `PATH` (stripping stale `kite-e2e-` entries) so `cmd.exe` never exceeds Windows' 8191-character variable limit when `.cmd` shims or compound commands run.
    - When a background job fails, `job.error` captures non-empty stderr or fallback stdout error lines; when an `update` command exits `0`, Kite invalidates caches and re-probes installed versions before emitting final `succeeded` status, marking the job `failed` with a clear error if the installed version remained `outdated`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features agent_maintenance::tests`

- **S2 — Prevent E2E sandbox pollution of Windows User `PATH`**:
  - Verbatim:
    > "hazlo"
  - Behavior:
    - `ensure_kite_bin_on_user_path` in `src-tauri/src/user_path.rs` skips mutating `HKCU\Environment\Path` under E2E sandboxes (`KITE_E2E_SANDBOX_ROOT` set or paths containing `kite-e2e-`), and `merge_user_path_value` prunes stale `kite-e2e-` temp segments rather than preserving them.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features user_path::tests`

- **S3 — Accurate UI state & visible error feedback in update surfaces**:
  - Verbatim:
    > "hazlo"
  - Behavior:
    - `AgentUpdatesPopover.tsx` clears its local pending flag once `triggerAgentToolJob` resolves or rejects and tracks live `activeJobs[engine]` status (`running`, `succeeded`, `failed`) without getting stuck on `"Actualizando..."`, displaying `job.error` when a job fails alongside `"Reintentar"`.
    - `ProviderConnectionPanel.tsx` displays an explicit error banner (with `job.error`) when `job?.status === 'failed'` so failures never revert silently to the idle button.
  - Checks: `npx vitest run src/components/updates/AgentUpdates.test.tsx src/components/quota/ProviderConnectionPanel.test.tsx`

- **S4 — Track updates only for configured providers with a per-provider toggle in Accounts & Providers**:
  - Verbatim:
    > "Por ejemplo, yo ahora mismo tengo solamente un provider, que es AntiGravity. Pero, al parecer, me detecta que tenga Grok Builds o algún otro, y me aparece las updates sobre eso. Pero a mí me interesa solamente las updates de Anti-Gravity."
    > "tenemos ya una lista de proveedores, tenemos los proveedores detectados, entonces en lugar de agregar como nuevas listas o nuevas tablas, con opción para actualizar o no, dentro de cada uno de esos proveedores que ya se tengan como instalados, o configurados dentro de la aplicación, deberíamos colocar un switch. Eh, por ejemplo en la parte práctica si yo me voy a la parte de accounts and providers sería bueno que en alguna parte tuviera como un switch para detectar actualizaciones."
  - Behavior:
    - Update tracking defaults to the user's configured providers in **Settings → Accounts & Providers** (`QuotaPreferences.enabledProviders`), excluding any engine explicitly switched off in `AgentUpdatePreferences.disabledEngines` (`localStorage` key `kite_agent_update_preferences_v1`). Unconfigured binaries installed on the host (e.g. `grok` when only `antigravity` is enabled) are neither remotely queried nor shown in `AgentUpdatesBadge`, `AgentUpdatesPopover`, or `QuotasTab` update chips.
    - `get_agent_updates_summary` accepts an optional `trackedEngines: string[]` payload in `src-tauri/src/agent_maintenance.rs`. When supplied, the backend skips remote version lookups (`fetch_remote`) for untracked engines, keys `AgentUpdatesSummaryCache` by the normalized tracked list, and remembers the last tracked set for post-job summary refreshes.
    - `ProviderConnectionPanel.tsx` renders a native `.ui-switch` ("Check for updates" / "Detectar actualizaciones") inside the existing `.qt-lifecycle` section of each CLI provider in **Accounts & Providers**. Toggling it immediately updates tracked advisories, `QuotasTab` sidebar chips, and the top-bar badge without adding any separate list or table.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_maintenance::tests` and `npx vitest run src/lib/agentUpdates.test.ts src/components/quota/ProviderConnectionPanel.test.tsx src/components/updates/AgentUpdates.test.tsx`

- **S5 — Auto-update switch in top-bar updates popover & automatic background installation**:
  - Verbatim:
    > "Por ejemplo, podríamos actualizar automáticamente, en lugar de tener que hacerlo manual. Podríamos tener un pequeño switch en alguna parte. Donde dirá. Si quieres actualizar automáticamente cuando esté disponible claramente."
    > "Eh y bueno el switch que de, que instale las actualizaciones automáticamente podría estar en la zona superior, en ese modal. Que aparezca como autoactualizado o algo así. No es necesario que esté como, este switch de auto actualizar en la misma parte que los providers. Eh, de las configuraciones. Diría yo que ese sería un buen comportamiento que eh, tendríamos. Y claro, bueno, cuando se tenga una actualización disponible, porque ya tenemos como un verificador. Cuando se detecte una, bueno, que se instale automáticamente."
  - Behavior:
    - `AgentUpdatesPopover.tsx` includes a compact **Auto-update** / **Auto-actualizar** `.ui-switch` bar directly below its header (persisted in `AgentUpdatePreferences.autoUpdate`, default `false`). It is not duplicated inside provider settings.
    - When `autoUpdate` is enabled, `src/lib/agentUpdates.ts` automatically triggers `triggerAgentToolJob(engine, 'update')` in the background whenever a tracked engine is detected as `outdated` (on startup check, periodic 60-minute check, post-refresh, or immediately upon toggling `autoUpdate` ON), deduplicating attempts per `(engine, latestVersion)` so a failing version never enters an infinite retry loop.
    - `AgentUpdatesBadge.tsx` remains visible while any tracked engine is `outdated` or has an active `running` / `failed` update job (or while the popover is open), surfacing progress/errors without cluttering the top bar when idle.
  - Checks: `npx vitest run src/lib/agentUpdates.test.ts src/components/updates/AgentUpdates.test.tsx` and `npm run verify:gate -- --rebuild-rust`

- **Agent Impact**: none — changes affect CLI update maintenance preferences, background update checks/jobs, and Settings/TitleBar UI surfaces only; no agent MCP tools, `agent_mind/` compilation, autonomy/tool policies, routines, ESTOP contracts, or bundled core skills are altered.

## Tasks

- [x] **T1** (`S2`, Risk: `item 3 (shared user_path helper & Registry PATH)`): Guard `src-tauri/src/user_path.rs` against E2E sandbox runs, prune stale `kite-e2e-` segments, add regression tests, and clean stale `kite-e2e-` entries from local `HKCU\Environment\Path`.
- [x] **T2** (`S1`, Risk: `item 3 (shared multi-engine tool runner)`): Update `src-tauri/src/agent_maintenance.rs` to resolve executables directly, compact child `PATH`, capture stdout fallback errors, verify post-update version state before reporting `succeeded`, and add Rust unit tests.
- [x] **T3** (`S3`, Risk: `none`): Fix stuck loading state and display `job.error` in `AgentUpdatesPopover.tsx` and `ProviderConnectionPanel.tsx` using existing design tokens, with Vitest regression coverage.
- [x] **T4** (`S1-S3`, Risk: `item 3`): Run `npm run verify:gate -- --rebuild-rust` and independent verifier audit.
- [ ] **T5** (`S4`, Risk: `item 3 (shared agent_maintenance summary cache & IPC payload)`): Support optional `trackedEngines` filtering and cache-keying in `src-tauri/src/agent_maintenance.rs` with Rust unit tests. *(Implemented; `cargo check`/`cargo build --bin kite-code` PASS; `cargo test --bin kite-code agent_maintenance::tests` blocked by pre-existing dirty `#[cfg(test)]` compile errors in `src-tauri/src/routines.rs:10760`.)*
- [x] **T6** (`S4-S5`, Risk: `none`): Add persisted `AgentUpdatePreferences` (`autoUpdate`, `disabledEngines`), tracked-provider projection synced with `QuotaPreferences.enabledProviders`, periodic check timer, and guarded automatic background update runner in `src/lib/agentUpdates.ts` + `src/types/agentUpdates.ts`.
- [x] **T7** (`S4-S5`, Risk: `none`): Add per-provider "Detect updates" / "Detectar actualizaciones" switch inside `ProviderConnectionPanel.tsx` (+ `QuotasTab.tsx` sidebar chip filtering) and top-bar "Auto-update" / "Auto-actualizar" switch inside `AgentUpdatesPopover.tsx` (+ updating badge state in `AgentUpdatesBadge.tsx`), bilingual ES/EN copy, token-compliant CSS, and Vitest coverage.
- [ ] **T8** (`S4-S5`, Risk: `item 3`): Run `npm run verify:gate -- --rebuild-rust` and Independent Visual Verifier audit across `topbar-popovers` and `settings-tasks`. *(Verified: `verify:ipc` PASS, scoped `verify:design` PASS (0 errors), sanitizer CLEAN, `vite build` PASS, `cargo build --bin kite-code` PASS, 43/43 Vitest PASS, `TOPBAR-POPOVERS-01` PASS, `SETTINGS-TASKS-01` quotas switch & screenshot verified before unrelated `layouts-mods` failure, Independent Verifier `thread:a2f05846-ffb6-420e-87f1-fcbc75d53110` returned `APPROVE`; full `verify:gate` blocked by pre-existing WIP errors on `feat/linux-port-and-remote-nodes`.)*

## Log

- **L1 (2026-11-27)**:
  > "verifica el porque en la parte de actualizacion cuando le doy en actualizar antigravity no lo hace"
- **L2 (2026-11-27)**:
  > "hazlo"
- **L3 (2026-11-27)**: Verified Tier 3 closeout. `verify:gate` (`--tier large --rebuild-rust --spec topbar-popovers,settings-tasks`) passed all 10 stages (`test-results/quality-gate/2026-11-27T18-52-17-048Z/report.json`), post-E2E `HKCU\Environment\Path` stayed clean (`822` chars, `has_e2e: False`), and Independent Verifier (`thread:ec010c14-0f29-4656-b4c9-961afd411c31`) returned Round 2 `APPROVE` (`S1: PASS`, `S2: PASS`, `S3: PASS`, `Defects: None.`).
- **L4 (2026-12-13)**:
  > "Creo que podríamos hacer ciertas mejoras en la parte de updates o actualizaciones de, bueno, los distintos CLI o agentes que damos soporte. Por ejemplo, podríamos actualizar automáticamente, en lugar de tener que hacerlo manual. Podríamos tener un pequeño switch en alguna parte. Donde dirá. Si quieres actualizar automáticamente cuando esté disponible claramente. Eh, y bueno, creo que eso sería un buen acierto. Con respecto a los que se solicitan o a los que se está como sincronizando, si es que hay actualizaciones o no. No veo específicamente una parte donde poder quitar o agregar. Por ejemplo, yo ahora mismo tengo solamente un provider, que es AntiGravity. Pero, al parecer, me detecta que tenga Grok Builds o algún otro, y me aparece las updates sobre eso. Pero a mí me interesa solamente las updates de Anti-Gravity. Por ende, debería haber algún lugar donde seleccionar. ¿Cuáles updates son las que quieres? Para esta parte."
- **L5 (2026-12-13)**:
  > "Eh, sí, claro, pero a ver, ahí está cosa que no me gustaría complicar más. Em, tenemos ya una lista de proveedores, tenemos los proveedores detectados, entonces en lugar de agregar como nuevas listas o nuevas tablas, con opción para actualizar o no, dentro de cada uno de esos proveedores que ya se tengan como instalados, o configurados dentro de la aplicación, deberíamos colocar un switch. Eh, por ejemplo en la parte práctica si yo me voy a la parte de accounts and providers sería bueno que en alguna parte tuviera como un switch para detectar actualizaciones. Eh y bueno el switch que de, que instale las actualizaciones automáticamente podría estar en la zona. superior, en ese modal. Que aparezca como autoactualizado o algo así. No es necesario que esté como, este switch de auto actualizar en la misma parte que los providers. Eh, de las configuraciones. Diría yo que ese sería un buen comportamiento que eh, tendríamos. Y claro, bueno, cuando se tenga una actualización disponible, porque ya tenemos como un verificador. Cuando se detecte una, bueno, que se instale automáticamente. Diría que no chocaría nada con el tema de que ya esté, por ejemplo, ejecutándose por alguna gente, porque ni siquiera ahora mismo choca, quiero decir, si yo estoy ejecutando un triage, puedo actualizar. Y simplemente la siguiente, el siguiente triage que abra ya vendrá con esa versión correcta. Entonces, bueno, creo que deberíamos continuar simplemente. Quiero que lo implementes."
- **L6 (2026-12-13)**: Implemented S4/S5 across Rust (`src-tauri/src/agent_maintenance.rs`) and React (`src/lib/agentUpdates.ts`, `AgentUpdatesBadge.tsx`, `AgentUpdatesPopover.tsx`, `ProviderConnectionPanel.tsx`, `QuotasTab.tsx`). Verified 43/43 Vitest (`agentUpdates`, `AgentUpdates`, `ProviderConnectionPanel`, `UnifiedAccountSync`, `QuotasTab`), `verify:ipc` PASS, scoped `verify:design` 0 errors, sanitizer CLEAN, `vite build` PASS, `cargo check`/`cargo build --bin kite-code` PASS, `TOPBAR-POPOVERS-01` PASS, `SETTINGS-TASKS-01` quotas switch verified live (`01b-settings-quotas-1366x840.png`), and Independent Verifier (`thread:a2f05846-ffb6-420e-87f1-fcbc75d53110`) returned `APPROVE`. Noted pre-existing branch WIP blockers (`routines.rs:10760` test compile, unrelated `tsc` errors, `layouts-mods` E2E card) preventing full-repo `verify:gate` / `cargo test --bin kite-code`.
