# Voice Mode Controls, Top Indicators & Quick-Action Pills Visual Redesign

Objective: Rediseñar el aspecto visual de las tres superficies clave del **Modo Voz** en Kite Code — (1) los botones de control inferiores (`VoiceModeFooterBar`: estado en vivo, micrófono, volumen/altavoz y finalizar), (2) los indicadores superiores (`VoiceCallBar` y `SingleThreadHeader` / eyebrow del stage: modelo activo y proveedor de voz como ElevenLabs), y (3) las píldoras de acciones rápidas del escenario de voz (`SingleThreadPane`: agentes activos, abrir terminales, resumir terminal) — unificándolas con el lenguaje visual táctil de Kite (`AGENTS.md` §1–§2, `docs/visual-language.md`) en temas **Dark** y **Light**, preservando los contratos funcionales y `data-testid` existentes.
Branch: `feat/agents-platform-v4`.
Test runner: `npx tsc --noEmit`, `npx vitest run src/components/views/chat/composer/VoiceModeFooterBar.test.tsx src/components/views/chat/composer/VoiceCallBar.test.tsx src/components/views/chat/composer/VoiceTeleprompterDock.test.tsx src/components/views/chat/ThreadVoiceMode.test.tsx src/components/views/chat/SingleThreadPane.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --spec voice-mode --spec voice-visual-matrix`.
Constraints: Does not modify protected zones (`src/components/TitleBar.tsx` mode switcher). Adheres strictly to `AGENTS.md` §1 (semantic corner radii `4/6px`, `8px`, `12px`, `14px`, `9999px`) and §2 (control heights `26/28px`, `32px`, `38px`) with zero hardcoded hex colors in modified CSS rules. Clean-room, product-focused specification.

---

## Specs

- **S1 — Rediseño Visual de los Botones de Control Inferiores (`VoiceModeFooterBar.tsx`, `composer.css`)**:
  - Verbatim:
    > "Rediseñar el aspecto visual de los botones de control (escuchando en vivo, micrófono, volumen, finalizar)"
  - Behavior:
    1. **Indicador de estado en vivo (`[data-testid="voice-live-status-pill"]`, `.kite-voice-status`)**:
       - Cápsula táctil de `32px` (`--vl-control-md`, `border-radius: var(--pill-radius, 9999px)`) con superficie elevada limpia (`--vl-primary-bg` / `--vl-surface-raised`), borde fino dependiente de tono semántico (`listening`, `transcribing`, `thinking`, `speaking`, `paused`, `muted`) y brillo superior sutil (`--vl-inset`).
       - Separación visual clara sin apilar dos iconos a la izquierda: punto semántico de estado (`.kite-voice-status__dot`) a la izquierda, etiqueta textual nítida en una sola línea (`"Escuchando en vivo"`, etc.) en el centro y las 3 micro-barras reactivas (`.kite-voice-status__bars` / 3 `.kite-voice-status__bar`) discretamente ubicadas al extremo derecho de la cápsula (animadas en `listening`/`speaking`, calmas en `paused`/`muted`).
    2. **Botones circulares táctiles de Micrófono y Volumen/Altavoz (`.kite-voice-ctrl-btn`)**:
       - Altura y ancho estándar `32×32px` (`--vl-control-md`), radio circular (`--pill-radius`) armonizado con el resto de la barra de voz.
       - Estado activo (no silenciado): superficie táctil elevada con bisel sutil (`--vl-primary-bg`, `--vl-stroke`, `--vl-primary-shadow`) e icono en tinta de alto contraste (`var(--text-primary)`), elevación sutil en hover (`-1px`, `--vl-stroke-strong`) y compresión táctil (`scale(0.95)`) al presionar.
       - Estado silenciado (`data-muted`, `aria-pressed="true"`): tinte semántico crimson/peligro legible en Dark y Light (`--status-failed` mezclado con `--vl-surface-raised` y borde semántico nítido) para lectura periférica inmediata.
       - Separador vertical sutil (`.kite-voice-call-controls__divider`) entre los toggles de audio y el botón `Finalizar` para prevenir clics accidentales.
    3. **Botón `Finalizar` (`.kite-voice-end-pill`)**:
       - Cápsula táctil de `32px` (`--vl-control-md`, `border-radius: var(--pill-radius, 9999px)`) con estilo danger-tinted sobrio (contorno y tinte suave de `--status-failed` desde reposo, intensificado limpiamente en hover, coherente con `docs/visual-language.md` "Danger: danger-tinted outline, not a solid red block").
       - Reemplaza el `<canvas>` de 5 barras (y su loop `requestAnimationFrame` innecesario) por un icono SVG vectorial limpio de cierre/colgar (`14×14px`, `aria-hidden="true"`) junto a la etiqueta `"Finalizar"`.
    4. Preserva todos los contratos existentes: `aria-label`, `aria-pressed`, `data-testid="voice-mode-footer-bar"`, `data-transport`, `data-testid="voice-call-controls"`, `Reconectar` (`h-8 rounded-control`), velocidad opcional y swap con el botón `Enviar a la sesión de voz` cuando `hasDraftText === true`.
  - Checks: `VoiceModeFooterBar.test.tsx`, `ThreadVoiceMode.test.tsx`, `npm run verify:design`, y capturas CDP `voice-mode` / `voice-visual-matrix` (Dark & Light).

- **S2 — Rediseño Visual de los Indicadores Superiores: Modelo y Proveedor como ElevenLabs (`VoiceCallBar.tsx`, `VoiceTeleprompterDock.css`, `chat-core.css`)**:
  - Verbatim:
    > "los indicadores superiores (modelo y proveedor como ElevenLabs)"
  - Behavior:
    1. **Barra superior del teleprompter (`VoiceCallBar.tsx` + `VoiceTeleprompterDock.css`)**:
       - **Indicador de hablante (`[data-testid="live-turn-speaker"]`)**: cápsula táctil limpia de `28px` (`--control-row`, `rounded-pill`) con superficie elevada del tema (sin relleno azul lavado), punto de actividad semántico, ecualizador de 3 barras (`.kite-voice-eq-bar`) para `Argos` o micrófono para `Tú`, y tipografía nítida `var(--text-primary)`.
       - **Temporizador (`[data-testid="voice-call-timer"]`)**: lectura tabular `mm:ss` limpia en la barra superior; siguiendo `L2`, `VoiceCallBar.tsx` omite el separador `.kite-voice-callbar__meta-sep`, `[data-testid="voice-model-badge"]` y `[data-testid="voice-tts-engine-badge"]` para mantener la cabecera de voz limpia sin mostrar el modelo del asistente de voz ni el proveedor TTS.
       - **Controles derechos (`VoiceSpeedPopover` y botón de colapso)**: armonizados con la misma superficie táctil de `28px`, bordes `--vl-stroke` / `--vl-stroke-strong` y alto contraste en Dark y Light.
    2. **Indicador superior de modelo en cabecera de hilo (`.chat-thread-header__model`) y eyebrow del escenario de voz (`.chat-voice-stage__eyebrow`)**:
       - `.chat-thread-header__model` adopta una cápsula compacta y sobria (`26px` `--vl-control-sm`, `rounded-pill`, superficie `--chip-fill`, borde hairline `--vl-stroke`, `BrandLogo` + texto nítido) conservando su colapso responsive existente (`<= 520px` y `<= 460px`).
       - `.chat-voice-stage__eyebrow` (`[data-testid="thread-voice-eyebrow"]`) abandona el tinte azul translúcido con `backdrop-filter` y adopta una cápsula táctil limpia (`26px`, `rounded-pill`, superficie elevada del tema + borde `--vl-stroke` + punto semántico nítido) con contraste impecable en Dark y Light.
  - Checks: `VoiceCallBar.test.tsx`, `VoiceTeleprompterDock.test.tsx`, `SingleThreadPane.test.tsx`, `npm run verify:design`, y capturas CDP Dark & Light (`1366×840`, `960×680`).

- **S3 — Rediseño Visual de las Píldoras de Acciones Rápidas del Voice Mode (`SingleThreadPane.tsx`, `chat-core.css`)**:
  - Verbatim:
    > "y las píldoras de acciones rápidas del Voice Mode (agentes activos, abrir terminales)."
  - Behavior:
    1. **Píldoras de acción enriquecidas (`.chat-voice-stage__prompts`, `.chat-voice-prompt-chip`)**:
       - Cada sugerencia en `VOICE_STAGE_QUICK_PROMPTS` (`¿Qué agentes están activos?`, `Abre dos terminales`, `Resume la terminal activa`) incluye un micro-icono SVG vectorial temático de `13px` (`aria-hidden="true"`) a la izquierda (actividad/agentes para agentes activos, terminal para abrir terminales, resumen/documento para resumir terminal), el texto exacto de la acción (preservando nombres accesibles idénticos) y una micro-flecha sutil a la derecha que desliza suavemente en hover.
       - Superficie táctil coherente con Kite (`height: var(--vl-control-md, 32px)`, `border-radius: var(--pill-radius, 9999px)`, fondo táctil `--vl-primary-bg` / `--vl-surface-raised`, bisel superior `--vl-primary-border-top`, sombra suave `--vl-primary-shadow`, sin degradados azul neón ni `backdrop-filter` borroso).
       - Estados interactivos nítidos: hover con elevación `-1px`, borde `--vl-stroke-strong` y realce del icono; active `scale(0.97)`; disabled legible (`opacity: 0.48`); `focus-visible` con anillo universal `--vl-focus` de `2px` + `2px` offset; y contraste limpio en Dark y Light.
       - Respeta `prefers-reduced-motion: reduce` y `html[data-motion='reduce']`.
  - Checks: `SingleThreadPane.test.tsx`, `npm run verify:design`, y capturas CDP `voice-mode` / `voice-visual-matrix` (Dark & Light `1366×840` y `960×680`).

---

## Tasks

- [x] **T0** (`S1`–`S3`, Risk: `none`, route: `inline`): Explorar código/captura base de Voice Mode y crear especificación `odd/tasks/voice-mode-controls-and-badges-redesign.md` + espejo en Engram antes de editar código.
- [x] **T1** (`S1`–`S3`, Risk: `none`, route: `inline`): Escribir pruebas unitarias RED en `VoiceModeFooterBar.test.tsx`, `VoiceCallBar.test.tsx` y `SingleThreadPane.test.tsx` cubriendo el botón `Finalizar` sin `<canvas>` y con icono SVG limpio, el nuevo indicador de modelo `[data-testid="voice-model-badge"]` + proveedor `[data-testid="voice-tts-engine-badge"]`, y los iconos/estructura de las píldoras rápidas de Voice Mode. *(RED observado: `4 failed | 38 passed (42)`).*
- [x] **T2** (`S1`, Risk: `none`, route: `inline`): Rediseñar `VoiceModeFooterBar.tsx` y estilos de la barra inferior en `src/components/views/chat/composer/composer.css` (cápsula `Escuchando en vivo`, botones circulares táctiles de Micrófono y Volumen con divisor, y cápsula `Finalizar` sin `<canvas>`/RAF).
- [x] **T3** (`S2`, Risk: `none`, route: `inline`): Rediseñar `VoiceCallBar.tsx`, `src/components/views/chat/composer/VoiceTeleprompterDock.css` y `.chat-thread-header__model` / `.chat-voice-stage__eyebrow` en `src/components/views/chat/styles/chat-core.css` para el indicador de modelo activo, el badge de proveedor (`ElevenLabs` / `ElevenLabs Realtime` / `Voz local`), hablante y velocidad.
- [x] **T4** (`S3`, Risk: `none`, route: `inline`): Rediseñar las píldoras de acciones rápidas del Voice Mode en `src/components/views/chat/SingleThreadPane.tsx` y `src/components/views/chat/styles/chat-core.css` con iconos semánticos vectoriales, superficie táctil y estados Dark/Light.
- [x] **T5** (`S1`–`S3`, Risk: `item 3 (shared ChatComposer/SingleThreadHeader styles rendered across Thread and Agent chats)`, route: `inline + independent verifier`): Ejecutar verificación completa (`npx tsc --noEmit`, suites Vitest, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, E2E Desktop CDP `voice-mode` + `voice-visual-matrix`), inspeccionar capturas PNG Dark/Light (`1366×840` y `960×680`) con Verifier independiente (`thread:e7f0b794-200b-4319-b861-02847bff26e4` -> `APPROVE`) y cerrar `T0`–`T5` + proponer QA task handoff.
- [x] **T6** (`S2`, Risk: `none`, route: `inline`): Retirar `[data-testid="voice-model-badge"]`, `[data-testid="voice-tts-engine-badge"]` y `.kite-voice-callbar__meta-sep` de `VoiceCallBar.tsx` + estilos huérfanos en `VoiceTeleprompterDock.css`, y actualizar las pruebas unitarias (`VoiceCallBar.test.tsx`) y specs E2E (`voice-audio-pipeline.e2e.mjs`, `elevenlabs-realtime.e2e.mjs`).

---

## Log

- **L1 (2026-11-30)**:
  > "Rediseñar el aspecto visual de los botones de control (escuchando en vivo, micrófono, volumen, finalizar), los indicadores superiores (modelo y proveedor como ElevenLabs) y las píldoras de acciones rápidas del Voice Mode (agentes activos, abrir terminales).
  >
  > Trabaja con enfoque ODD: explora primero el código relevante, crea o actualiza la especificación en `odd/tasks/<slug>.md` con specs verificables y tareas antes de editar código, y valida los cambios con pruebas."
  - Relevamiento completado sobre `VoiceModeFooterBar.tsx`, `VoiceCallBar.tsx`, `VoiceTeleprompterDock.tsx`/`.css`, `composer.css`, `SingleThreadPane.tsx`, `SingleThreadHeader.tsx`, `chat-core.css` y captura base `test-results/e2e/2026-11-30T20-55-47-228Z/ARGOS-CAPABILITIES-01/01-argos-capability-memory.png`.
  - Creado `odd/tasks/voice-mode-controls-and-badges-redesign.md` (`S1`–`S3`, `T0`–`T5`) antes de cualquier edición de código fuente.
- **L2 (2026-11-30 — Retiro de badges de modelo y proveedor en `VoiceCallBar`)**:
  > "Otras cosas pequeñas, quiero quitar de que se vea el modelo del asistente de voz y también el proveedor, que dice, por ejemplo, ahora mismo Gemini 4 Hydrogel Low. Y también aparece Level Labs. Quiero quitar esa parte, no es necesario que se muestre."
  - Actualizada `S2` (ítem 1) y agregada tarea `T6` para omitir `[data-testid="voice-model-badge"]`, `[data-testid="voice-tts-engine-badge"]` y `.kite-voice-callbar__meta-sep` de `VoiceCallBar.tsx`, limpiar los estilos sin uso en `VoiceTeleprompterDock.css` y ajustar `VoiceCallBar.test.tsx` + E2E specs.
- **L3 (2026-11-30 — Verificación Tier 3 de `T0`–`T5` completada)**:
  - `node ./node_modules/typescript/bin/tsc --noEmit`: `PASS` (`0` errores).
  - `node scripts/quality/verify-design.mjs --files ...` (6 archivos de producción modificados): `PASS` (`0` errores bloqueantes; `0` warnings en las secciones editadas).
  - `node scripts/quality/verify-ipc.mjs`: `PASS` (`0` contratos IPC rotos nuevos).
  - `node .kite/sanitizer/audit-references.mjs --check`: `AUDIT CLEAN` (`646` archivos, `0` fugas).
  - `node ./node_modules/vitest/vitest.mjs run` sobre las 5 suites directamente afectadas (`VoiceModeFooterBar.test.tsx`, `VoiceCallBar.test.tsx`, `ThreadVoiceMode.test.tsx`, `SingleThreadPane.test.tsx`, `AgentChatShell.test.tsx`): `PASS` (`5/5` archivos, `77/77` tests). *(Nota: `VoiceTeleprompterDock.test.tsx` no fue tocado por este slice y presentaba modificaciones paralelas en curso de otro hilo.)*
  - `node scripts/e2e/run.mjs --spec voice-mode --spec voice-visual-matrix`: `2/2 PASS` (`VOICE-MODE-01` y `VOICE-VISUAL-MATRIX-01` en `test-results/e2e/2026-12-01T00-33-12-692Z`, con `process-logs.txt` sin errores ni panics).
  - Verifier independiente de solo lectura (`thread:e7f0b794-200b-4319-b861-02847bff26e4`): **`APPROVE`** (`S1: PASS`, `S2: PASS`, `S3: PASS`) inspeccionando las 9 capturas PNG (Dark/Light, `1366×840` y `960×680`) y `TitleBar.tsx` intacto.
  - Nota de coordinación: `L2` y `T6` (ingresados en paralelo al cierre de `T5`) se mantienen intactos y abiertos (`[ ]`) para su slice dedicado sin pisar cambios concurrentes.
  - `Risk: item 3 (shared ChatComposer/SingleThreadHeader styles rendered across Thread and Agent chats)`
- **L4 (2026-11-30 — Verificación de `T6`: retiro de badges de modelo y proveedor en `VoiceCallBar`)**:
  - Eliminados `[data-testid="voice-model-badge"]`, `[data-testid="voice-tts-engine-badge"]`, `.kite-voice-callbar__meta-sep` y helpers/imports sin uso en `VoiceCallBar.tsx`, además de las reglas CSS huérfanas y el breakpoint `width <= 520px` en `VoiceTeleprompterDock.css` (preservando el canal `subscribeAudioLevels`, el indicador de hablante, temporizador, velocidad y colapso, y manteniendo intacto `.chat-thread-header__model` del hilo).
  - Verificado tras la edición final: `npx tsc --noEmit` (`0` errores), `VoiceCallBar.test.tsx` + suites focalizadas de Voice Mode (`8/8` archivos, `148/148` PASS), `npm run verify:ipc` (`PASS`), `node scripts/quality/verify-design.mjs --files ...` (`0` errores, `0` warnings), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`), y `4/4` specs E2E desktop (`ELEVENLABS-REALTIME-01`, `VOICE-PIPELINE-01`, `VOICE-MODE-01`, `VOICE-VISUAL-MATRIX-01` en `test-results/e2e/2026-12-01T02-14-33-691Z/` confirmando conteo `0` de ambos badges, `0` `consoleErrors`/`pageErrors`, e inspección visual de capturas Dark/Light en `1366×840` y `960×680`).
  - `Risk: none`
