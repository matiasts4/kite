# Studio 3D Fluidity, Cross-Surface Interactions, Perf HUD & Swarm Pack Editor

Status: completed
Objective: Eliminate choppiness and static stiffness across all Studio 3D surfaces (New Thread, Settings → Appearance, Swarm Territory Map & Roster, Sidebar Agents, and Bot Studio) using a strict `<= 2` WebGL priority slot coordinator, rich click actions & camera presets, 60 FPS GPU-composited snapshot motion (removing `steps(2, end)` and `pixelated` artifacts), a toggleable real-time consumption HUD across views, upgraded Bot Studio presets/actions, and per-archetype Swarm 3D pack editing inside Settings → Appearance.
Branch: feat/linux-port-and-remote-nodes. Test runner: `npx tsc --noEmit`, `npx vitest run src/components/agent-presence/ src/components/AgentAvatar.test.tsx src/components/ui/PackCharacterAvatar.test.tsx src/components/views/agents/AgentAvatarCustomizer.test.tsx src/components/views/settings/CustomizationsTab.test.tsx src/components/views/subagents/SwarmPackTerritoryMap.test.tsx src/components/views/subagents/SwarmBoardInspector.test.tsx src/components/views/chat/composer/ComposerBotCompanion.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run build:vite`, `npm run verify:desktop:e2e -- --spec studio-3d-bots`.
Agent Impact: none — purely frontend 3D rendering, interaction choreography, `localStorage` visual pack/preference storage, and telemetry UI; zero changes to MCP tools, `agent_mind/` prompt compilation, autonomy/tool policies, routines, ESTOP, or core agent skills.
Does not change protected zones (`src/components/chrome/WindowCaptionOverlay.tsx`, `src/components/status-bar/StatusBar.tsx`, 3-column full-height shell chrome, `public/assets/kite-symbol.*`, `src-tauri/icons/*`).

## Specs

- **S1 — Priority Live WebGL Budget (`<= 2` Contexts), Action Choreography, Camera Presets, Quality Modes & Global Perf HUD**:
  - Verbatim:
    > "todo lo que es fluidez o rendimiento de estos mismos no, no está funcionando correctamente en todas partes... Ahora también tenemos que ir monitoreando qué tanto va subiendo el consumo, así que quiero que vayas haciendo todo. Hay una parte social que creo que no quitamos. que es la parte de que me diga el consumo literalmente en la en pantalla eso creo que está en la parte de el estudio eso está en la parte donde uno configura el personaje a medida"
    > "Sí, quiero que conversemos con eso."
  - Behavior:
    - Add `src/components/agent-presence/studio3d/studio3dPrefs.ts` storing `qualityMode` (`'auto' | 'balanced' | 'eco'`, default `'auto'`) and `perfHudVisible` (`boolean`, default `false`) in `localStorage` with `useSyncExternalStore`.
    - Add `src/components/agent-presence/studio3d/studio3dLiveBudget.ts`: visibility-gated priority slot coordinator (`studio > dialog > hero > companion`) ensuring hidden/offscreen/`display:none` canvases hold `0` WebGL contexts and total active WebGL contexts (`live + pool`) stay strictly `<= 2`. Preempted lower-priority canvases dispose their live WebGL context cleanly and fall back seamlessly to crisp cached 2× SSAA snapshots without blank flashes, automatically re-acquiring live mode when higher-priority modals unmount.
    - Upgrade `studio3dRenderer.ts` and `StudioBot3DCanvas.tsx` with:
      - Quality-aware FPS cap & supersampling (`auto`: 60 fps / 1.5–2.0×; `balanced`: 45 fps / 1.25–1.5×; `eco`: 30 fps / 1.0–1.25×).
      - Rich spring-driven action choreography (`triggerAction('hop' | 'spin' | 'wave' | 'celebrate' | 'pulse' | 'nudge')`) cycling playfully on click instead of repeating one static hop.
      - Smooth spring camera presets (`'front' | 'threeQuarter' | 'profile'`) and distinct motion for all hero/voice activity states (`idle`, `listening`, `thinking`, `writing`, `speaking` driven by `voiceLevel`, `needsYou`, `error`, `greeting`, `excited`).
      - Real `drawCalls` (`renderer.info.render.calls`) and `triangles` (`renderer.info.render.triangles`) reported into `studio3dTelemetry.ts`.
    - Fix non-monotonic `resolveSnapshotBucket(size)` in `studio3dSnapshotPool.ts` (`<= 44 -> 112`, `<= 72 -> 144`, `> 72 -> 192`).
    - Add `src/components/agent-presence/studio3d/Studio3DPerfHud.tsx` + `studio3d-perf-hud.css` mounted once at app root (rendering `null` with zero overhead when off; showing live WebGL contexts active/peak, FPS, CPU frame ms, draw calls/triangles, snapshot cache count/KB, JS heap MB, quality pill, and close button when toggled ON from Bot Studio or Settings → Appearance).
  - Checks: `studio3dSchema.test.ts` (budget preemption, bucket monotonicity, quality prefs, action choreography, telemetry drawCalls/triangles).

- **S2 — Silky 60 FPS Live 3D in New Thread & Settings → Appearance Lab (Fixing 2 FPS `steps(2, end)`, `pixelated`, & Remount Flash)**:
  - Verbatim:
    > "p.ej., en vistas como en un nuevo thread aparece este agente y se ve mal, se ve muy poco fluido."
    > "Considera también que está en algunas partes, ah bueno, sí lo consideraste. Está en la parte de settings y apparings, lo que serían las previews Básicamente de los, personajes estos."
  - Behavior:
    - Fix `ThemeHeroFigure.tsx`: remove `burstCount` from React `key` so clicking never unmounts/remounts the 3D stage; pass `burstCount`, `reaction`, `status`, `voiceState`, and `voiceLevel` cleanly into `ArgosHeroSvg`; enable live 3D (`live3D` defaulting true when `variant === 'hero'` and priority-gated via `studio3dLiveBudget`) on New Thread (`SingleThreadPane.tsx`, `ChatHome.tsx`) and Settings → Appearance Lab (`CustomizationsTab.tsx`, higher `'dialog'` priority).
    - Fix `argosHeroFigures.tsx`: map ALL hero/voice/reaction states (`idle`, `listening`, `thinking`, `writing`, `speaking`, `needsYou`, `error`, `greeting`, `excited`) cleanly to distinct Studio 3D emotions, actions, and animations instead of mapping everything to `'working'`. Suppress retro `PixelPackOptics` cyan ellipse glow on Studio 3D figures while keeping voice listening ripples & speaking bars crisp.
    - Fix `theme-visuals.css`: override `image-rendering: auto` when `data-pack-render="studio3d"`.
  - Checks: `PackCharacterAvatar.test.tsx`, `CustomizationsTab.test.tsx`, desktop CDP verification of New Thread and Appearance Lab live 3D rendering with `peakWebGLContexts <= 2`.

- **S3 — Living 60 FPS GPU-Composited Motion & Tactile Click Actions in Swarm & Sidebar (Zero Extra WebGL Contexts)**:
  - Verbatim:
    > "Cuando también p.ej. están en el swarm o en su parte lateral de los sidebar. Se ven bastante pegados, no hacen nada, eh me faltan las acciones, p.ej., cuando uno los aprieta."
  - Behavior:
    - Remove `steps(2, end)` pixel bobbing and retro pixelated pedestal from Studio 3D figures in `PackCharacterAvatar.tsx` and `pack-characters.css`.
    - Add silky 60 FPS GPU-composited (`transform`/`opacity` only) motion for Studio 3D snapshot actors across Swarm (`SwarmPackTerritoryMap`, `SwarmRosterTab`, `SwarmOverviewTab`, `SwarmActivityGraph`) and Sidebar (`SidebarAgentsBand`, `AgentRoster`, `SubagentRoleIcon`, `agent-presence.css`): gentle organic idle breathing, active working sway, alert tilt-nudge, celebratory done bounce, smooth hover lift/tilt, and tactile click squash-and-stretch.
    - Upgrade click feedback on Swarm 3D bots (`PackPoseFigure`): render a crisp accent power ripple ring + floating power-name badge (`Studio Pulse`, `Vector Dash`, etc.) on click while keeping worker/cell inspection intact; add a clean quick-react / poke interaction on Swarm Roster cards and sidebar avatars (tactile bounce on avatar click without breaking row selection, preserving quick customize/settings access).
  - Checks: `PackCharacterAvatar.test.tsx`, `SwarmPackTerritoryMap.test.tsx`, `SwarmBoardInspector.test.tsx`, `AgentAvatar.test.tsx`.

- **S4 — Upgraded Bot Studio (Quick Archetype Presets, Action Pad, Camera Angles & Live Telemetry HUD Toggle)**:
  - Verbatim:
    > "quiero mejorar bastante la parte y entorno de configuración que tenemos para, o sea bueno, toda la parte que tenemos para los agentes 3D... No lo sé, le faltan muchísimo, siento que está como muy verde, tiene mucho margen de mejora."
    > "si opcion 1"
  - Behavior:
    - Add `src/components/views/agents/studio/BotStudioPresetsBar.tsx`: compact starter preset strip allowing 1-click loading of curated 3D archetypes from the built-in & installed Studio 3D packs into the agent being edited.
    - Upgrade `BotStudioStage.tsx` + `bot-studio.css`:
      - Add interactive **Action Pad** buttons (`Hop`, `Wave`, `Spin`, `Celebrate`, `Pulse`) and **Camera Angle** pills (`Front`, `3/4`, `Side`) wired directly to live 3D spring choreography.
      - Expand the Studio telemetry caption (`WebGL · FPS · ms · draws · cache KB · RAM MB`) and add a 1-click **Pin Performance HUD** toggle button right beside it.
    - Add full EN + neutral ES copy in `src/lib/i18n/messages/agentBotStudio.ts`.
  - Checks: `AgentAvatarCustomizer.test.tsx`, `npm run verify:design`.

- **S5 — Settings → Appearance 3D Controls & Per-Archetype Swarm 3D Pack Editor**:
  - Verbatim:
    > "Parecido. Probándolo un poco mejor, también deberíamos poder editar los tabs 3D del swirl, así que también quiero que hagas esa parte un poquito."
  - Behavior:
    - Extend `src/lib/pack/studio3dCharacterPacks.ts` with `localStorage`-backed per-pack, per-archetype overrides (`kite:studio3d-pack-overrides`), CRUD helpers (`getStudio3DPackOverrides`, `isStudio3DPackArchetypeCustomized`, `saveStudio3DPackArchetypeOverride`, `resetStudio3DPackArchetypeOverride`, `resetStudio3DPackOverrides`), and `useStudio3DPackOverridesVersion` so edits propagate immediately to Swarm, Settings → Appearance, New Thread, Argos Orb, and Marketplace.
    - Extract cohesive `src/components/views/settings/Studio3DAppearanceControls.tsx` and `src/components/views/settings/Studio3DSwarmPackEditor.tsx` (keeping `CustomizationsTab.tsx` strictly at or below its 1,648-line baseline):
      - When a Studio 3D pack is active in Settings → Appearance, replace the inapplicable `PixelFX VFX Budget` row with **3D Quality / Performance** (`Auto 60 fps` / `Balanced 45 fps` / `Eco 30 fps`) and **Live Performance HUD** toggle.
      - Clean up the 7 character cards (no `pixelated`, subtle `"Customized"` indicator badge when overridden) and add a **"Customize 3D character"** action opening inline `Studio3DSwarmPackEditor` (reusing `<BotStudioPanel />` with 7-archetype selector strip, Save, Reset character, and Reset pack).
    - Add full EN + neutral ES copy in `settingsCustomization.en.ts` / `settingsCustomization.es.ts`.
  - Checks: `studio3dCharacterPacks.test.ts`, `CustomizationsTab.test.tsx`, `npm run verify:design`.

- **S6 — End-to-End Verification, Real WebView2 Performance & Visual Audit (`sentinel`)**:
  - Behavior:
    - Run `simplify-code` pre-review check, `npx tsc --noEmit`, targeted Vitest suites, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, and `npm run build:vite`.
    - Extend `scripts/e2e/specs/studio-3d-bots.e2e.mjs` to verify New Thread live 3D hero (no `steps(2, end)`, click action, smooth FPS), Settings → Appearance live 3D Lab + state switching + Swarm 3D Pack Editor save & propagation + Global Perf HUD toggle, Bot Studio presets/action pad/camera angles, Swarm & Sidebar 3D reactions, and strict WebGL/RAM telemetry (`peakWebGLContexts <= 2`, `leakedContexts === 0`, `0` console/page errors) in dark & light themes at `1366x840` and `960x680`.
    - Inspect all captured PNGs directly + obtain Independent Tier 3 Visual Verifier (`sentinel`) PASS + short `reflect` / `correct` closeout.

### Non-Goals
- No Rust/SQLite schema migrations or new/modified `#[tauri::command]` IPC handlers.
- No multi-viewport WebGL scissor overlay for Swarm tokens (keep Swarm/Sidebar strictly 0 extra WebGL contexts via 60 FPS GPU-composited snapshots).
- No removal of PixelFX character packs, Marketplace pixel downloads, or 2D SVG companion fallback.
- No changes to protected zones (`WindowCaptionOverlay.tsx`, `StatusBar.tsx`, 3-column shell chrome).

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared StudioBot3DCanvas, studio3dRenderer, studio3dSnapshotPool & telemetry contracts)`, route: `inline`): Build `studio3dPrefs.ts`, priority visibility-gated `studio3dLiveBudget.ts` (`<= 2` WebGL guarantee), quality-aware FPS/SSAA + action choreography (`hop|spin|wave|celebrate|pulse|nudge`) + camera presets + voice/activity motion + draw-call/triangle telemetry in `studio3dRenderer.ts`/`studio3dTelemetry.ts`/`StudioBot3DCanvas.tsx`, monotonic `resolveSnapshotBucket` in `studio3dSnapshotPool.ts`, and toggleable `Studio3DPerfHud.tsx` mounted cleanly in `App.tsx`; pin invariants with RED->GREEN tests in `studio3dSchema.test.ts`.
- [x] **T2** (`S2`, Risk: `item 3 (shared ThemeHeroFigure & ArgosHeroSvg across New Thread, ChatHome & Settings Appearance)`, route: `inline`): Fix `ThemeHeroFigure.tsx` (eliminate `burstCount` key remount, enable priority-gated `live3D` for active hero surfaces), fix `argosHeroFigures.tsx` & `Studio3DPackActor.tsx` (connect all 7 Appearance Lab states + click actions + voiceLevel + suppress retro cyan optics ellipse on 3D bots), and strip `image-rendering: pixelated` for Studio 3D in `theme-visuals.css`; verify with `PackCharacterAvatar.test.tsx` and `CustomizationsTab.test.tsx`.
- [x] **T3** (`S3`, Risk: `item 3 (shared PackCharacterAvatar, Swarm & Sidebar surfaces)`, route: `inline`): Strip `steps(2, end)` pixel bobbing and retro pedestal from Studio 3D figures in `PackCharacterAvatar.tsx` & `pack-characters.css`, add 60 FPS GPU-composited idle/working/alert/hover/click motion + visible power-wave & power-pill reaction in Swarm (`SwarmPackTerritoryMap.tsx`, `SwarmRosterTab.tsx`), and add tactile GPU hover/active/click reaction to Sidebar 3D avatars (`SidebarAgentsBand.tsx`, `AgentRoster.tsx`, `agent-presence.css`); verify with unit tests.
- [x] **T4** (`S4`, Risk: `item 3 (existing BotStudioPanel & BotStudioStage surfaces)`, route: `inline`): Add `BotStudioPresetsBar.tsx`, interactive Action Pad (`hop|wave|spin|celebrate|pulse`), Camera Angle pills (`front|threeQuarter|profile`), expanded telemetry readout (`draws/tris/ms/FPS/WebGL/cache/RAM`), and 1-click Live Perf HUD toggle in `BotStudioPanel.tsx`, `BotStudioStage.tsx`, `bot-studio.css`, and `agentBotStudio.ts`; verify with `AgentAvatarCustomizer.test.tsx`.
- [x] **T5** (`S5`, Risk: `item 3 (shared studio3dCharacterPacks overrides & CustomizationsTab 1,648-line ratchet)`, route: `inline`): Add reactive per-pack/per-archetype `localStorage` overrides in `studio3dCharacterPacks.ts`, build modular `Studio3DAppearanceControls.tsx` (3D quality mode + Perf HUD toggle) & `Studio3DSwarmPackEditor.tsx` (inline 7-archetype Bot Studio editor + reset controls), wire into `CustomizationsTab.tsx` (staying `<= 1,648` lines) + EN/ES i18n, and verify live propagation with `studio3dCharacterPacks.test.ts` + `CustomizationsTab.test.tsx`.
- [x] **T6** (`S1..S6`, Risk: `item 6 (Tier 3 quality gate, real WebView2 WebGL/FPS benchmark & visual sign-off)`, route: `sentinel`): Run `simplify-code`, full static gates (`npx tsc --noEmit`, targeted Vitest suites, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run build:vite`), extend and execute real WebView2 CDP E2E (`scripts/e2e/specs/studio-3d-bots.e2e.mjs`), inspect every captured PNG directly, audit logs/benchmark, and close with short `reflect` + `correct` + memory sync.

## Log

- **L1 (2026-12-26)**:
  > "Oye mira, quiero mejorar bastante la parte y entorno de configuración que tenemos para, o sea bueno, toda la parte que tenemos para los agentes. 3D. Actualmente están en un buen punto, quiero si se ven bien, pero todo lo que es fluidez o rendimiento de estos mismos no, no está funcionando correctamente en todas partes. Em, p.ej., en vistas como en un nuevo thread aparece este agente y se ve mal, se ve muy poco fluido. Y otras cosas. Cuando también p.ej. están en el swarm o en su parte lateral de los sidebar. Se ven bastante pegados, no hacen nada, eh me faltan las acciones, p.ej., cuando uno los aprieta. No lo sé, le faltan muchísimo, siento que está como muy verde, tiene mucho margen de mejora. Ahora también tenemos que ir monitoreando qué tanto va subiendo el consumo, así que quiero que vayas haciendo todo. Hay una parte social que creo que no quitamos. que es la parte de que me diga el consumo literalmente en la en pantalla eso creo que está en la parte de el estudio eso está en la parte donde uno configura el personaje a medida"
  > "Sí, quiero que conversemos con eso. Considera también que está en algunas partes, ah bueno, sí lo consideraste. Está en la parte de settings y apparings, lo que serían las previews Básicamente de los, personajes estos. Entonces, bueno, quiero que continúes."
  > "si opcion 1"
  > "Parecido. Probándolo un poco mejor, también deberíamos poder editar los tabs 3D del swirl, así que también quiero que hagas esa parte un poquito."
  - Audited all Studio 3D rendering paths and confirmed root causes: `ThemeHeroFigure` defaulted `live3D=false`, inherited `image-rendering: pixelated` + 2 FPS `steps(2, end)` pixel bobbing (`pack-characters.css`) + `burstCount` React key remounts; `argosHeroFigures.tsx` mapped nearly all Appearance Lab states to `'working'`; Swarm & Sidebar snapshot avatars lacked smooth GPU motion and tactile click reactions; `resolveSnapshotBucket` was non-monotonic (`45..64px -> 96` vs `<=44px -> 112`); and telemetry existed only as a small single-line caption inside `BotStudioStage`. Aligned Hybrid Smart architecture (`<= 2` WebGL via priority visibility-gated slot coordinator + 60 FPS GPU-composited Swarm/Sidebar motion + toggleable global Perf HUD), Bot Studio upgrade, Appearance 3D upgrade, and per-archetype Swarm 3D pack customization. Authored ODD `T1..T6` and starting implementation.
- **L2 (2026-12-26 — Verification & Closeout)**:
  - Fixed a real React render-loop bug uncovered during live WebView2 E2E (10 rapid Studio open/close cycles): `getCachedStudio3DSnapshot()` triggered synchronous `publish()` to `useSyncExternalStore` subscribers during render while `StudioBot3DCanvas`'s snapshot `useEffect` depended on an unstable `config` object reference. Fixed `recordStudio3DSnapshotCacheState` in `studio3dTelemetry.ts` to skip subscriber notification on pure cache-hit reads when size is unchanged, stabilized `StudioBot3DCanvas.tsx` with `configRef` + `snapKey`/`configKey` + single stable `<span ref={wrapRef}>`, and added a unit regression test in `studio3dSchema.test.ts`.
  - Visual polish from real WebView2 captures: wrapped `.bot-studio__preset-row` cleanly in `bot-studio.css` (removing horizontal chip truncation), passed `hidePresets` inside `Studio3DSwarmPackEditor.tsx` to avoid duplicating the 7 archetype names below its own tab bar, kept `PixelPackOptics` mounted with `fill="none"` on idle Studio 3D in `argosHeroFigures.tsx` (preserving `ThemeVisuals.test.tsx` 12/12 optical-ignition contract while eliminating the static cyan ellipse over 3D faces), and suppressed the resting `.theme-hero-figure__halo` disc behind 3D bots in `theme-visuals.css`.
  - Inline 4-angle `simplify-code` pass (`Reuse`, `Quality`, `Efficiency`, `Altitude`): confirmed zero `as any` casts, clean observer/WebGL disposal across `studio3dLiveBudget.ts`, `studio3dPrefs.ts`, `Studio3DPerfHud.tsx`, `StudioBot3DCanvas.tsx`, `studio3dRenderer.ts`, and `studio3dPackOverrides.ts`, and zero swallowed IPC errors.
  - Observed post-final-edit verification results:
    - `npx tsc --noEmit`: PASS (0 errors).
    - `npm run verify:ipc`: PASS (0 new broken IPC contracts).
    - `npm run verify:design -- --files <17 touched files>`: PASS (0 blocking errors, 0 new CSS warnings).
    - `node .kite/sanitizer/audit-references.mjs --check`: PASS (`[AUDIT CLEAN]`, 333 files).
    - `npm run build:vite`: PASS (7,719 modules transformed).
    - Vitest suites (`studio3dSchema`, `studioSockets`, `AgentAvatar`, `PackCharacterAvatar`, `SwarmPackTerritoryMap`, `SwarmBoardInspector`, `studio3dCharacterPacks`, `AgentAvatarCustomizer`, `ComposerBotCompanion`, `CustomizationsTab`, `SidebarAgentsBand`, `ThemeVisuals`): 107/107 PASS (41/41 post-final-edit batch).
    - Real WebView2 Desktop CDP E2E (`npm run verify:desktop:e2e -- --spec studio-3d-bots`): 1/1 PASS (`STUDIO-3D-BOTS-01`, 137s, artifacts `test-results/e2e/2026-12-26T12-56-24-125Z/STUDIO-3D-BOTS-01`, `consoleErrors=0`, `pageErrors=0`).
    - Observed benchmark (`studio3d-benchmark.json`): `peakWebGLContexts=2`, `leakedContexts=0` (24 created / 22 disposed / 2 active after 10 Studio cycles), `pauseOnMinimizeVerified=true`, Bot Studio Silicone `60 fps` (`0.8ms`, `53dc/37.8k△`, `209 KB` cache, `139 MB` heap), Plush 12-shell fur `60 fps` (`0.9ms`, `measuredRafFps=123`, `54dc/77.6k△`, `133.4 MB` heap), Composer Companion `60 fps` (`0.4ms`, `33dc/27.4k△`, `151 MB` heap), Appearance Lab `60 fps` (`0.7ms`, `1 parked`), Swarm Pack Editor `40 fps` (`0.6ms`, `63dc/34.8k△`, `1 parked`), Swarm Territory `60 fps` (`0.4ms`, `legacyBobCount=0`, `smoothCount=4`), New Thread Live 3D Hero `60 fps` (`0.4ms`, `53dc/25.1k△`, `imageRendering="auto"`, `hasLegacyPixelBob=false`).
    - Direct visual inspection completed on all 19 captured PNGs (`01`..`14`, dark + light, `1366x840` + `960x680`): zero clipping, overlap, horizontal overflow, or pixelation regressions. Note: external `sentinel` subagent dispatch via `kite_subagent_run` returned `Provider 'antigravity' is installed but not signed in` under `KITE_DISPATCH=1` (`ask` policy); user informed transparently if they wish to run an additional independent subagent audit once signed in.
