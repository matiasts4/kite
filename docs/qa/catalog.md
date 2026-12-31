# Catálogo de pruebas de Kite

Fuente de verdad para ids, áreas, tipos y estado. Historial de ejecuciones de browser-lane append-only en [`catalog-runs.jsonl`](catalog-runs.jsonl).

## Carril Desktop E2E Real (`verify:desktop:e2e`)

**Carril principal:** `npm run verify:desktop:e2e` → Tauri + WebView2 real vía CDP (`scripts/e2e/run.mjs`) con sandbox aislado y shims CLI deterministas (`scripts/e2e/fake-driver/`). Sustituye al antiguo carril HTTP simulado para validar UI real, streaming IPC, subagentes/swarm y geometría sin saltarse hit-testing.

| id | spec | pasos / aserción | estado | última corrida | nota |
|----|------|------------------|--------|--------------|------|
| DESKTOP-SMOKE-01 | `desktop-smoke` | Shell Tauri real sin boot gate + toggle `Thread` hit-testable + composer listo | passed | 2026-11-15 verify:desktop:e2e | Sabotage `--sabotage=overlay` verifica rechazo de oclusión |
| THREAD-STREAM-01 | `thread-streaming` | Deltas mid-turn en vivo (`Interrupt`/estado activo) → cierre `idle` automático | passed | 2026-11-15 verify:desktop:e2e | Sabotage `--sabotage=ipc-drop` verifica fallo ante corte IPC |
| THREAD-SWITCH-01 | `thread-streaming` | Cambio entre Thread A en curso y Thread B sin perder estado ni mezclar streams | passed | 2026-11-15 verify:desktop:e2e | Cubierto dentro de `thread-streaming.e2e.mjs` |
| THREAD-SEARCH-TITLES-01 | `thread-search-titles` | Título semántico en vivo (`gemini-4-hydrogen --effort low` -> evento `chat-thread-title-updated`) + búsqueda full-text SQLite FTS5 en sidebar (cuerpo, acentos `busqueda`/`búsqueda`, backfill de threads previos, snippet `<mark>` centrado, click-to-open) en `1366x840` y `960x680` | passed | 2026-12-03 verify:desktop:e2e | ODD `odd/tasks/thread-smart-titles-and-fulltext-search.md` |
| THREAD-DOCK-ISO-01 | `thread-right-dock-isolation` | Aislamiento de RightDock por thread (abierto/cerrado, tabs Browser/Files/Diffs, ancho/aspect ratio independiente, sin mezcla entre Thread Alpha ↔ Thread Beta) preservando modo Code global + geometría `1366x840`/`960x680` | passed | 2026-12-03 verify:desktop:e2e | Sabotage `--sabotage=overlay` verificado + Independent Visual Verifier `APPROVE` (`odd/tasks/per-thread-right-dock-isolation.md`) |
| RIGHT-DOCK-TERM-01 | `right-dock-terminal` | Múltiples pestañas `Terminal` / `Terminal 2` desde `+ New tab` en RightDock con ConPTY vivo, header/menú de paridad con modo Code, aislamiento y keep-alive entre tabs/hilos, teardown al cerrar pestaña y geometría `1366x840`/`960x680` | passed | 2026-12-04 verify:desktop:e2e | Sabotage `--sabotage=overlay` verificado + Independent Visual Verifier `APPROVE` (`odd/tasks/right-dock-terminal-tab.md`) |
| ORCH-SUB-01 | `orchestration` | Fan-out paralelo `Worker Alpha` / `Worker Beta` + inspección en RightDock `Subagents` | passed | 2026-11-15 verify:desktop:e2e | Verified live con `win-shim-v1.exe` |
| ORCH-SWARM-01 | `orchestration` | Swarm `E2E Release Swarm` (`@scout`, `@verifier`) en tablero RightDock `Subagents` | passed | 2026-11-15 verify:desktop:e2e | Corregido `name_taken` por placeholders `child_thread_id.is_none()` en `execute_swarm_add` |
| ORCH-FAIL-01 | `orchestration` | Propagación visible de subagente fallido (`Crasher Worker` -> `Failed` + `subagent_error`) sin quedar en spinner colgado | passed | 2026-11-15 verify:desktop:e2e | Cubierto en `orchestration.e2e.mjs` |
| UI-LAYOUT-01 | `ui-layout` | Cero overflow horizontal, cero overlap entre controles/filas en `1366x840` y `960x680` (RightDock cerrado/abierto) y cero clics forzados | passed | 2026-11-15 verify:desktop:e2e | Corregido shrink flex de wrappers en `.kite-composer-footer-left` (`composer.css`) |
| AGENTS-ROUTINES-01 | `agents-routines` | Modo Agent + Roster/AgentsView + navegación a Routines sin overflow/overlap ni errores de página en `1366x840` y `960x680` | passed | 2026-11-25 verify:desktop:e2e | Agregado en Fase 2 (`odd/tasks/engineering-quality-gate-and-delivery-loop.md`) |
| PROACTIVE-AGENTS-VOICE-01 | `proactive-agents-voice` | Templates gallery `Proactive` first category + live starter routine opt-in install, 3-level `Proactive Posture` (`On Demand` / `Proactive` / `Autonomous`) persistence, Safe Background presets (`commit_safety`, `reference_cleanup`, `daily_commits`) in Routines editor, shell `data-active-view`/`data-active-agent-id` attributes, Agent Voice Mode parity, and idempotent `sync_voice_turn_to_thread` across UI reload without duplicate message cards at `1366x840` and `960x680` (`scripts/e2e/specs/proactive-agents-voice.e2e.mjs`) | passed | 2026-12-07 verify:desktop:e2e | Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 2789ms`) + Final Visual PNG Auditor (`pro`) `APPROVE`; ODD `odd/tasks/proactive-agents-v3-autonomy-templates-and-voice-context.md` (`S8`, `T9`) |
| ROADMAP-PRODUCT-OWNER-01 | `roadmap-product-owner` | Galería `Templates -> Proactive -> Product Owner` (postura `Proactive`, `2 routines`, `Activate selected routines on install`), Mod oficial `Project Roadmap` en `Settings -> Layouts y Mods -> Instalados`, montaje completo en RightDock (`>= 95%` ancho) leyendo `odd/ROADMAP.md` real (`@container` 2x2 en `960x680`), pestaña `Memoria Base` sincronizando ODDs reales en SQLite FTS5 (`150 specs, 354 registros`, búsqueda FTS5/limpieza/aviso `Sincronización al día`), y `ODD Tracker` pestaña `Archivados` con fixture `Reemplazado`, `consoleErrors=0, pageErrors=0` (`scripts/e2e/specs/roadmap-product-owner.e2e.mjs`) | passed | 2026-12-08 verify:desktop:e2e | Run `18540ms` (`1/1`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 5533ms`) + 6 PNGs inspeccionados (`01`..`06`); ODD `odd/tasks/project-memory-product-owner-and-roadmap.md` (`T8`) |
| CAMPAIGNS-01 | `campaigns` | Navegación a `Campaigns` desde `SidebarQuickNav` + montaje de `CampaignsView` + `CampaignEditorDrawer` (`SelectMenu` con labels visibles, cero `<select>` nativo, preset Canary y Focus Charter) con cero overflow/overlap ni errores de consola/página en `1366x840` y `960x680` (`scripts/e2e/specs/campaigns.e2e.mjs`) | passed | 2026-12-06 verify:gate --tier large --spec campaigns | ODD `odd/tasks/autonomous-evolution-campaigns.md` (`S10`, `T8`, `T14`) + Independent Visual Verifier Round 2 `APPROVE` |
| SETTINGS-TASKS-01 | `settings-tasks` | Modal Settings (General, Notifications, Audio/Argos, Subagents) + pestaña Tasks/Tickets en RightDock con IPC real y cero overlap | passed | 2026-11-25 verify:desktop:e2e | Agregado en Fase 2 (`odd/tasks/engineering-quality-gate-and-delivery-loop.md`) |
| CODE-DIFFS-01 | `code-diffs` | Modo Code + canvas de workspace + pestaña Diffs sin overflow/overlap ni errores en `1366x840` y `960x680` | passed | 2026-11-25 verify:desktop:e2e | Agregado en Fase 2 (`odd/tasks/engineering-quality-gate-and-delivery-loop.md`) |
| DIFFS-REVIEW-01 | `diffs-review-and-thread-actions` | Filas por acción en timeline del hilo (lecturas agrupadas en `ChatWorkGroup`, ediciones `.ts`/`.md` con `DiffStatBadge` estilizado en eager + diff unificado inline sin scrollbar horizontal fantasma + botón `Open diff`, y ejecuciones de terminal con pill de estado + salida acotada), clic real `Open diff` hacia RightDock review-first (`DiffsCommitBar` colapsada + drawer expandible, `DiffFileTree` auto-colapsado en `<640px`, archivo enfocado auto-expandido con Shadow DOM, toolbar sin overlap/recorte y `ChangedFilesCard` legible en `1366x840` y `960x680`) (`scripts/e2e/specs/diffs-review-and-thread-actions.e2e.mjs`) | passed | 2026-12-26 verify:desktop:e2e | Run `64536ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + `THREAD-STREAM-01` `58438ms` (`1/1`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 21098ms`) + Independent `sentinel` Visual Verifier Round 2 `APPROVE` (`01`..`04`, `thread:1f6e89b5-6a53-4a60-9741-221848130c7d`); ODD `odd/tasks/diffs-review-ux-perf-and-thread-actions.md` (`S1`–`S5`, `T1`–`T6`) |
| UI-KIT-01 | `ui-kit` | Ruta dev `?ui-kit=1` de primitivos core (`Button`, `Field`, `Card`, `Modal`, `Tabs`, `Badge`, `EmptyState`, `SelectMenu`) con interacción y capturas `1366x840`/`960x680` | passed | 2026-11-25 verify:desktop:e2e | Agregado en Fase 3 (`odd/tasks/engineering-quality-gate-and-delivery-loop.md`) |
| BROWSER-AGENT-01 | `browser-agent` | WebView2 COM CDP real (1-turn `open` con `background: false`, autoreuso automático por thread sin `surfaceId` (`reused: true`) + `newTab: true` explícito + `tabs` con `displayUrl`/`ownerThreadId` + invariante de único `BrowserView` sin splits duales ni popups espurios de RightDock, `unchanged_stub` vía `kite-ctx` v4, `batch(autoSaveIntent)` -> `replay`, aprobación `js_eval` con política explícita, aura Shadow-DOM `#kite-edge-aura` nítida `2px` + bloqueo `#kite-input-shield` + pill flotante `#kite-stop-btn` vía `Runtime.bindingCalled` + cursor `#kite-cursor` + captura limpia, `BrowserCostStrip` colapsable por `$`, cutouts Win32 `SetWindowRgn` en popovers globales y overflow, fidelidad Desktop 1:1 sin override `1280x800` huérfano + zoom nativo `SetZoomFactor` en `Laptop (Fit) 1280×800` + reset `Desktop`, resize fluido en RightDock y Center Workbench split `WorkbenchSplitResizer` con HWND alineado `<=2px`, `hostFacts` receipt, `emulate` dark/reset, `storage` `[REDACTED]`, `metrics`, error de navegación fail-fast sin sugerir puerto caído, `Settings -> Navegador` y compactación `DockTabBar` en `960x680`) | passed | 2026-12-26 verify:desktop:e2e | Run `42319ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 14970ms`) + Direct visual inspection of all `13` PNGs `01`–`11` (`odd/tasks/browser-tab-reuse-single-view-and-lifecycle.md`; note: `sentinel` subagent unavailable due to `antigravity` sign-in) |
| BG-TASKS-E2E-01 | `background-tasks` | Exclusión total de subagentes (ni en curso ni finalizados aparecen en `BackgroundTasksPill`) + proceso oculto real (`kite dispatch agent bg-task run`) con pill viva, popover hacia arriba, preview de salida, Stop real (`taskkill /T /F` -> `1 finished task`), Dismiss (`×`) permanente en SQLite y `Clear finished` en `1366x840` y `960x680` (`scripts/e2e/specs/background-tasks.e2e.mjs`) | passed | 2026-12-10 verify:desktop:e2e | Run `44580ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + `--sabotage=overlay` (`[SABOTAGE CAUGHT] 14886ms`) + 4 PNGs inspeccionados (`01`..`04`); ODD `odd/tasks/reactive-background-tasks-and-thread-watches.md` (`T8`–`T10`) |
| THINKING-EFFORT-01 | `thinking-effort` | Selector redondeado y arrastrable `ThinkingEffortSelector` unificado en `ModelPickerPopover`: click commit + pointer-drag scrubbing (`Very High -> Low -> Reset -> Very High`), adaptación dinámica 4 tiers -> 3 tiers (`Gemini 4 Neon` -> `Claude Opus 5.5`), modo compacto en `Orchestrator (Neon)` Planner/Executor, fallback dinámico por proveedor (`Codex Automatic`), cero truncamiento ni solapamiento con TitleBar en `1366x840` y `960x680` (`scripts/e2e/specs/thinking-effort.e2e.mjs`) | passed | 2026-12-15 verify:desktop:e2e | Run `36822ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + `--sabotage=overlay` (`[SABOTAGE CAUGHT] 29022ms`) + Independent `sentinel` Visual Verifier `APPROVE` (`01`..`06`, `thread:22944c18-65d3-421e-8de9-cb3b3068c9db`); ODD `odd/tasks/dynamic-thinking-effort-selector.md` (`S1`–`S2`) |
| UNIFIED-MEMORY-HARNESS-01 | `unified-memory-harness` | Settings `Agents & Subagents -> Harness & External Hosts` (matriz 8 hosts, rule token-budget bars, `Preview Plan` dry-run, drawer `Backups & Rollback`, cutover card) + RightDock `Project Roadmap -> Memoria Base v2` (scopes `Project/Personal/All`, `Conflicts`, drawer cronológico `Timeline`, preview de consolidación multi-selección con fingerprint SHA-256, `Git Export`) sin overflow ni errores en `1366x840` y `960x680` (`scripts/e2e/specs/unified-memory-harness.e2e.mjs`) | passed | 2026-12-15 verify:desktop:e2e | Run `9068ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 3590ms`) + Dual Blind Neon Reviewers Round 2 `APPROVE` (`6` PNGs inspeccionados `01`..`06`); ODD `odd/tasks/unified-memory-harness-and-bidirectional-sync.md` (`S1`–`S7`) |
| SUBAGENTS-SETTINGS-01 | `subagents-settings` | Hidratación rápida en dos fases de `Settings -> Subagents` (`cachedOnly: true`, lectura/guardado IPC `<= 2500ms` sin re-sondeo bloqueante de 23 CLIs), persistencia de stack (`gemini-4-hydrogen` + `gemini-4-neon`, política `allow`) entre cambios de pestaña, selector activo de orquestador (`Antigravity` -> modelo -> `Automático`) y geometría sin overflow/solapamiento en `1366x840` y `960x680` (`scripts/e2e/specs/subagents-settings.e2e.mjs`) | passed | 2026-12-17 verify:desktop:e2e | Run `16209ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 4983ms`) + Independent `sentinel` Visual Verifier Round 1 `APPROVE` (`4` PNGs inspeccionados `01`..`04`, `thread:21c50cb8-5ed0-48b8-9550-839fdeaec315`); ODD `odd/tasks/subagent-routing-sync-and-settings-hardening.md` (`S1`–`S4`) |
| REMOTE-VPS-SETTINGS-POLISH-01 | `remote-vps-and-settings-polish` | Vista Remote VPS con header sin solapamiento (`grid` responsive en `<=1320px`/`<=680px`) y paridad glass Tier-1 (`--glass-island-bg` + `--glass-composer-bg`), rediseño semántico de `ModelPricingSection` y `ContextEconomySection` sin Tailwind muerto, knobs `.ui-switch__knob` en `ContextEconomySection` y `BrowserTab`, selección neutral en `Settings -> Chat`, eliminación de huecos verticales en `Kite Harness` (`.settings-row__copy`) e hidratación instantánea sin flashes `<SettingsTabFallback />` en `1366x840` y `960x680` (`scripts/e2e/specs/remote-vps-and-settings-polish.e2e.mjs`) | passed | 2026-12-17 verify:desktop:e2e | Run `15818ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 6647ms`) + Independent `sentinel` Visual Verifier Round 1 `APPROVE` (`7` PNGs inspeccionados `01`..`07`, `thread:64f4d0f1-b049-456b-b5ca-7918ade8fbda`); ODD `odd/tasks/remote-vps-and-settings-polish.md` (`S1`–`S5`) |
| KITESPACE-SPACES-01 | `kitespace-spaces` | Migración automática `kitespace-slots` → `kitespace-spaces`, montaje de pill `Spaces` en StatusBar y popover accionable (`Warm +2` → `+ Chat` desde warm-pool → edición en slot vía `workspacePath` IPC → `Diff` unificado inline → confirmación protegida en `Discard` sucio → `Land` real al checkout + reciclaje de slot) con cero overflow/clipping/emojis ni errores de consola en `1366x840` y `960x680` (`scripts/e2e/specs/kitespace-spaces.e2e.mjs`) | passed | 2026-12-24 verify:desktop:e2e | Run `37717ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 22045ms`, oclusión en StatusBar) + 3 PNGs inspeccionados (`01`..`03`); ODD `odd/tasks/kitespace-lifecycle-and-actionable-spaces.md` (`S4`–`S6`) |
| MOBILE-EMULATOR-01 | `mobile-emulator` | Panel nativo `Mobile` en RightDock (`Ctrl+Alt+M`), toggle `Frameless`, menú `More`, split vertical RightDock (`Files` + `Agents`/`Mobile`), split horizontal en Center Workbench (`1366x840` y `960x680` con cero overflow, ajuste de chasis y cero solapamiento de toolbar), `Settings -> Mobile Emulator` con SDK detectado y carril live opcional (`KITE_E2E_LIVE_AVD=kite_pixel8`: boot headless, `scrcpy-server` v2.4, decodificación real WebCodecs H.264 `576x1280` en `<canvas>`, tap + rotación `landscape left` y apagado limpio `EMULATOR_PROCS=0`) (`scripts/e2e/specs/mobile-emulator.e2e.mjs`) | passed | 2026-12-26 verify:desktop:e2e | Run live `kite_pixel8` `57961ms` (`1/1`, `consoleErrors=0, pageErrors=0`, `576x1280`, `EMULATOR_PROCS=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 16386ms`) + 8 PNGs inspeccionados (`01`..`08`); ODD `odd/tasks/native-mobile-emulator.md` (`S1`–`S6`) |
| SETTINGS-CONTROLS-PARITY-01 | `settings-controls-parity` | Paridad visual de controles en `Settings -> Chat` (card única `Comportamiento del chat` con `SelectMenu` + `.ui-segmented`/`SegmentedIndicator` y cero `.settings-choice-row`), `Settings -> Mobile Emulator` (`.ui-card`, `.ui-card__row`, 3 `.ui-segmented` con indicador activo, 3 `.ui-switch` con knob y cero checkboxes nativos), `Settings -> Proveedores -> Formato` (`.ui-segmented` estándar sin `.qt-segment--compact`) y `Settings -> Argos -> Grok` (`.ui-switch` en `.ui-card`) en `1366x840` y `960x680` (`scripts/e2e/specs/settings-controls-parity.e2e.mjs`) | passed | 2026-12-27 verify:desktop:e2e | Run `27879ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 61475ms`) + Independent `sentinel` Visual Verifier Round 1 `APPROVE` (`01`..`06`, `thread:d70c8667-2db1-4b7d-824c-1add8a33afb3`); ODD `odd/tasks/settings-controls-and-mobile-emulator-parity.md` (`S1`–`S3`) |
| COMPACTION-FLOW-01 | `compaction-queue-and-divider` | Divisor editorial compacto de compactación (`<=30px`, ícono `10px`, líneas cortas) sin fila `Working…` duplicada durante `/compact`, protección de cola en `QueuedRunsControl` (`Waiting for compaction to finish…`, sin botón `Send now`, `Ctrl+Enter`/steer redirigido a cola) y auto-envío en backend al cerrar compactación sin cancelar ni fallar en `1366x840`, `960x680` y modo claro (`scripts/e2e/specs/compaction-queue-and-divider.e2e.mjs`) | passed | 2026-12-27 verify:desktop:e2e | Run `42131ms` (`1/1`, `consoleErrors=0, pageErrors=0`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 32369ms`) + 4 PNGs inspeccionados (`01`..`04`); ODD `odd/tasks/context-occupancy-and-compaction-v2.md` (`S3`, `S5`, `T20`–`T22`) |
| CHARACTER-2D-UNIFICATION-01 | `character-2d-unification` | Unificación 2D pura (PixelFX + 2D Shapes, `0` WebGL canvases, `0` nodos Studio 3D): normalización automática de `kite:pack-pixel-preset='studio3d'` → `'pack'`, `Settings -> Appearance` (packs `The Pack` / `Side Prowl` + fila `PixelFX effects` `Balanced`/`Eco`/`Off` sin controles 3D muertos), `Marketplace -> Characters` (solo packs PixelFX), `Agents Hub` y `Agent Avatar Studio` de 2 pestañas (`Pixel Characters` / `2D Shapes`) en `1366x840` y `960x680` (`scripts/e2e/specs/character-2d-unification.e2e.mjs`) | passed | 2026-12-31 verify:desktop:e2e | Run `14533ms` (`1/1`, `pageErrors=0`, `0` WebGL contexts, `RAM 462–639 MB`) + Sabotage `--sabotage=overlay` (`[SABOTAGE CAUGHT] 4011ms`) + 6 PNGs inspeccionados (`01`..`06`); ODD `odd/tasks/remove-studio3d-2d-character-unification.md` (`S1`–`S5`, `T1`–`T6`) |

---

## Carril Legacy Browser Mock (`dev:browser`)

**Carril legacy (solo HTTP simulado):** `npm run dev:browser` → `server/server.mjs` (mock Express + SSE) + Vite en `http://127.0.0.1:1430` · Playwright `npm run verify:browser:smoke` / `npm run verify:browser:qa` · No valida WebView2, IPC Rust ni procesos CLI reales.

## Reglas

- Cada **id** es estable; no se reutiliza ni renombra.
- Antes de diseñar un caso nuevo, buscar el id. Si está `passed`, solo regresión.
- Si la función cambia, id nuevo; el viejo pasa a `deferred` con motivo en **nota**.
- **última corrida:** fecha ISO + comando (`verify:browser:smoke`, `verify:browser:qa`, navegador integrado, `vitest`).

## Tipos

| Tipo | Uso |
|------|-----|
| boot | Superficie abre; gate de navegador no tapa |
| utterance | Frase Zed → acción (corpus `utterances.es.json`) |
| flow | Varios pasos; fallo corta el guion |
| target | Acción en agente/terminal nombrado |
| negative | Orden ambigua no dispara acción peligrosa |
| empty | Sin sesión; mensaje claro, no “Working” eterno |
| persist | Segundo turno conserva el primero |
| stop | Cortar turno/voz sin trabar |
| error-surface | IPC/cuota no tapan el chat |
| nav | Pestaña/ajuste abre |
| a11y-hook | testid/aria-label del runner |
| desktop-only | `deferred` hasta `npm run tauri dev` |

---

## Lane

| id | tipo | pasos / aserción | estado | última corrida | nota |
|----|------|------------------|--------|--------------|------|
| LANE-BOOT-01 | boot | Abre carril: sin tarjeta Tauri, `zed-input`, modo Agent, roster solo Antigravity | passed | 2026-10-20 verify:browser:qa | |

---

## Zed — Ola 1

| id | tipo | pasos / aserción | estado | última corrida | nota |
|----|------|------------------|--------|--------------|------|
| ZED-SPAWN-01 | utterance | «abre 2 terminales con antigravity» → status OK, ≥2 `terminal-pane` | passed | 2026-10-20 verify:browser:smoke | |
| ZED-SUM-01 | target | «qué está haciendo Orion» → cita buffer; reserva: a veces mezclaba terminales | passed | 2026-10-20 verify:browser:smoke | Superseded por ZED-SUM-02 para resumen limpio |
| ZED-SUM-02 | target | «resume qué dijo Nova» → status nombra Nova/`[Nova]`, sin Orion | passed | 2026-10-21 verify:browser:qa (zed1) | Heurístico + resumen local |
| ZED-INJ-01 | target | «en la terminal de Orion escribe: lista…» → inyectado en Orion | passed | 2026-10-21 verify:browser:qa (zed1) | |
| ZED-CLOSE-01 | target | «cierra la terminal Nova» → 1 pane restante | passed | 2026-10-21 verify:browser:qa (zed1) | |
| ZED-CLOSE-02 | empty | «cierra las terminales» + «resume Orion» → sin panes, mensaje vacío | passed | 2026-10-21 verify:browser:qa (zed1) | |

## Zed — Ola 2

| id | tipo | pasos / aserción | estado | última corrida | nota |
|----|------|------------------|--------|--------------|------|
| ZED-SPAWN-02 | utterance | Una terminal antigravity + tarea ipc | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-SPAWN-03 | utterance | «abre dos terminales…» → exactamente 2 panes | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-SUM-03 | target | «cómo va Orion» + «estado de la terminal 1» | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-SUM-04 | negative | Sin terminales, «resume la tarea» → no abre | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-INJ-02 | negative | «en la terminal abierta qué hay» → narrate, no inject | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-SUB-01 | utterance | Delegar subagente antigravity | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-WEB-01 | utterance | «abre https://example.com» | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-STOP-01 | stop | «callate» / silenciar altavoz | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-MOVE-01 | nav | Arrastrar píldora, recargar, input usable | passed | 2026-10-21 verify:browser:qa (zed2) | |
| ZED-SET-01 | nav | Ajustes → pestaña Asistente Zed | passed | 2026-10-21 verify:browser:qa (zed2) | Sidebar Settings |

## Zed — Aplazado

| id | tipo | estado | nota |
|----|------|--------|------|
| ZED-VOICE-01 | desktop-only | deferred | Mic headless inestable |
| ZED-TTS-01 | desktop-only | deferred | TTS altavoz |
| ZED-CLOUD-01 | deferred | deferred | Planner cloud fuera del carril |
| ZED-PTY-01 | desktop-only | deferred | Antigravity CLI real |

---

## Agent — Ola 1

| id | tipo | pasos / aserción | estado | última corrida | nota |
|----|------|------------------|--------|--------------|------|
| AGENT-BOOT-01 | boot | Modo Agent, Antigravity en roster (1 fila) | passed | 2026-10-21 verify:browser:qa (agent1) | |
| AGENT-CHAT-01 | flow | Mensaje composer → `[Antigravity]` | passed | 2026-10-20 navegador integrado | |
| AGENT-CHAT-02 | persist | Segundo turno; primer mensaje visible en hilo | passed | 2026-10-21 verify:browser:qa (agent1) | Mock guarda user+assistant |
| AGENT-CHAT-03 | empty | Send disabled; Enter no turno vacío | passed | 2026-10-21 verify:browser:qa (agent1) | |
| AGENT-CHAT-04 | stop | Stop devuelve composer a idle | passed | 2026-10-21 verify:browser:qa (agent1) | |

## Agent — Ola 2

| id | tipo | pasos / aserción | estado | última corrida | nota |
|----|------|------------------|--------|--------------|------|
| AGENT-TERM-01 | nav | Pestaña Terminal abre sin ENOENT powershell | passed | 2026-10-21 verify:browser:qa (agent2) | |
| AGENT-SET-01 | nav | Panel settings abre | passed | 2026-10-21 verify:browser:qa (agent2) | |
| AGENT-MEM-01 | nav | Memory room abre | passed | 2026-10-21 verify:browser:qa (agent2) | |
| AGENT-SKILL-01 | nav | Skills abre | passed | 2026-10-21 verify:browser:qa (agent2) | |
| AGENT-FILE-01 | negative | Adjuntar no congela composer | passed | 2026-10-21 verify:browser:qa (agent2) | |
| AGENT-ERR-01 | error-surface | Sin `Cannot find module` en banner | passed | 2026-10-21 verify:browser:qa (agent2) | |
| AGENT-NEW-01 | persist | New chat → hilo vacío | passed | 2026-10-21 verify:browser:qa (agent2) | |
| AGENT-ARCH-01 | nav | Archivar saca de lista activa | passed | 2026-10-21 verify:browser:qa (agent2) | |

## Agent — Aplazado

| id | tipo | estado | nota |
|----|------|--------|------|
| AGENT-LIVE-01 | desktop-only | deferred | Turno real CLI |
| AGENT-CREATE-01 | deferred | deferred | Asistente alta agente |
| AGENT-AUTO-01 | deferred | deferred | Autopilot |

---

## Otras áreas (reservado)

| id | área | estado | nota |
|----|------|--------|------|
| CODE-PANE-01 | code | planned | Abrir pane |
| CODE-SPLIT-01 | code | planned | Split |
| CODE-CLOSE-01 | code | planned | Cerrar sin perder workspace |
| THREAD-HOME-01 | thread | planned | Home acepta prompt |
| THREAD-SEND-01 | thread | planned | Turno simulado |
| THREAD-HAND-01 | thread | deferred | Handoff multi-cuenta |
| SET-GEN-01 | settings | planned | General |
| SET-VOICE-01 | settings | planned | Voice |
| SET-QUOTA-01 | settings | planned | Cuotas sin error módulo |
| SET-KEYS-01 | settings | planned | Atajos listados |
| ROUT-LIST-01 | routines | planned | Lista rutinas |
| ROUT-RUN-01 | routines | planned | Run simulado fixture |
| DESK-BOOT-01 | desktop | deferred | `tauri dev` sin gate |
| DESK-PTY-01 | desktop | deferred | PTY real |

---

## Comandos

```powershell
# Carril Desktop E2E Real (recomendado — Tauri + WebView2 CDP aislado)
npm run verify:desktop:e2e
npm run verify:desktop:e2e -- --spec desktop-smoke
npm run verify:desktop:e2e -- --sabotage=overlay --spec desktop-smoke
npm run verify:desktop:e2e -- --sabotage=ipc-drop --spec thread-streaming

# Carril Legacy HTTP Mock (solo UI aislada sin IPC Rust)
npm run dev:browser
npm run verify:browser:smoke
npm run verify:browser:qa
$env:QA_WAVE='zed1'; npm run verify:browser:qa
```

Tras una corrida verde de QA, actualizar **estado** y **última corrida** de los ids cubiertos en esta tabla.
