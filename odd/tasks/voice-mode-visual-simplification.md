# Voice Mode Visual Simplification — Orb Removal, Redesigned Bottom Control Bar & Surface Cleanup

Objective: Simplificar y mejorar la presentación visual del **Modo Voz** en `Thread` y `Agent` eliminando el escenario del orbe (`ZedOrb`/`ArgosOrb`) y sus anillos decorativos, rediseñando la barra inferior de controles (`VoiceModeFooterBar`: estado en vivo, micrófono, audio y finalizar) en una única barra limpia y coherente con `ChatComposer`, y retirando las capas visuales competitivas (atmósfera de puntos/blur, doble barra apilada, glow WebGL secundario y borde cónico giratorio).
Branch: `feat/agents-platform-v4`.
Test runner: `npx tsc --noEmit`, `npx vitest run src/components/views/chat/ThreadVoiceMode.test.tsx src/components/views/chat/composer/VoiceModeFooterBar.test.tsx src/components/views/chat/composer/VoiceTeleprompterDock.test.tsx src/components/views/chat/composer/VoiceCallBar.test.tsx src/components/views/chat/SingleThreadPane.test.tsx src/components/views/agents/AgentChatShell.test.tsx`, `npm run verify:design`, `npm run verify:ipc`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --spec voice-mode --spec voice-visual-matrix`.
Connected ODDs:
- `odd/tasks/thread-voice-mode.md` (`S1–S10`, `T1–T21`): ciclo de sesión en `voiceSessionStore`, entrada desde `ChatComposer`, transcripción en textarea, proyección cronológica en timeline y aislamiento de `ArgosStrip`.
- `odd/tasks/argos-voice-mode-roadmap.md` (`S1–S5`, `T0–T10`): unificación de sesión, ventana manos libres y estados veraces de escucha.
- `odd/tasks/voice-mode-experience-and-talker-architecture.md` (`S1–S8`, `T1–T16`): teleprompter editorial, control de velocidad, avisos de inactividad y tarjeta post-llamada.
- `odd/tasks/argos-voice-iterative-qa-lab.md` (`S4`, `T4`): laboratorio QA visual y matriz CDP Dark/Light.
Constraints: No modifica zonas protegidas (`src/components/TitleBar.tsx` mode switcher). Cumple estrictamente `AGENTS.md` §1 (radios semánticos `4/6px`, `8px`, `12px`, `14px`, `9999px`), §2 (alturas `26/28px`, `32px`, `38px`) y cero hex hardcodeados en CSS (`npm run verify:design`). Preserva la transcripción parcial en vivo dentro del `<textarea>` del composer, `ConsultativeDraftCard`, la proyección cronológica de turnos/subagentes y la tarjeta post-llamada `VoiceTranscriptCard`. Especificación 100% orientada al producto y limpia de referencias externas.

---

## Relevamiento Base vs Arquitectura Objetivo

El relevamiento previo sobre el estado actual del Modo Voz en `Thread` (`SingleThreadPane.tsx`, `ChatComposer.tsx`, `VoiceModeFooterBar.tsx`, `VoiceTeleprompterDock.tsx`, `VoiceCallBar.tsx`, `ComposerVoiceGlow.tsx`, `VoiceWaveRibbon.tsx`, `chat-core.css`, `composer.css`, `VoiceTeleprompterDock.css`) identificó cinco capas apiladas y tres puntos de fricción principales:

1. **Orbe solo en estado vacío (`SingleThreadPane.tsx`)**: `<ZedOrb size={128} />` y `.chat-voice-stage__frame` (con `__halo`, `__orbit`, `__sonar` y `__reticle`) solo viven dentro de `isDraft`; apenas entra el primer turno desaparecen por completo.
2. **Doble barra apilada (`VoiceCallBar` + `VoiceModeFooterBar`)**: conviven dos barras de controles arriba y abajo del bloque del composer (`VoiceCallBar` con speaker, timer, badge de motor `ElevenLabs`/`Voz local`, selector de velocidad y colapsar; `VoiceModeFooterBar` con `Escuchando en vivo`, micrófono, altavoz y `Finalizar`). Además, al tipear (`hasDraftText`), `VoiceModeFooterBar` oculta todos los controles de llamada para mostrar solo `Enviar`.
3. **Exceso de capas y loops de animación simultáneos**: `.chat-voice-atmosphere` (aurora blur + grilla radial de `22px` + viñeta), `ComposerVoiceGlow` (segundo contexto WebGL2 + `.kite-composer-voice-ring`), borde cónico rotatorio (`@property --kite-voice-beam-angle`), `VoiceWaveRibbon` (Canvas 2D `requestAnimationFrame`) y otro `<canvas>` de 5 barras dentro del botón `Finalizar`.

```text
ANTES (5 capas superpuestas en Thread Voice Mode)
┌──────────────────────────────────────────────────────────────────────┐
│ .chat-voice-atmosphere (aurora blur + grilla 22px + viñeta)          │
│   └─ isDraft: .chat-voice-stage (ZedOrb WebGL2 + 4 anillos + chips)  │
│   └─ turns>0: SingleThreadTranscript                                 │
├──────────────────────────────────────────────────────────────────────┤
│ VoiceTeleprompterDock (card glass)                                   │
│   ├─ VoiceCallBar [Argos | 01:24 | ElevenLabs | 1.0x | ▾]            │
│   └─ VoiceWaveRibbon (68px/22px Canvas RAF) / Karaoke                │
├──────────────────────────────────────────────────────────────────────┤
│ ComposerVoiceGlow (WebGL2) + border-beam cónico giratorio            │
│ ChatComposer (.kite-composer-main--voice-active)                     │
│   ├─ <textarea> ("Escribir en la sesión de voz…")                    │
│   └─ VoiceModeFooterBar: [●||| Escuchando]  [🎙] [🔊] [|||| Finalizar]│
│      (si hasDraftText: oculta [🎙] [🔊] [Finalizar] y deja solo [↑]) │
└──────────────────────────────────────────────────────────────────────┘

DESPUÉS (superficie limpia, sin orbe, una sola barra inferior)
┌──────────────────────────────────────────────────────────────────────┐
│ Fondo limpio del tema (sin grilla de puntos ni blurs competitivos)   │
│   ├─ isDraft: .chat-draft-hero--voice sobrio (eyebrow + título +     │
│   │           subtítulo + 3 chips rápidos; 0 orbe WebGL, 0 anillos)  │
│   └─ turns>0: SingleThreadTranscript (turnos, trazas, subagentes)    │
├──────────────────────────────────────────────────────────────────────┤
│ Salida activa del agente (solo cuando transcribe, piensa o habla):   │
│   └─ Teleprompter editorial minimalista (sin VoiceCallBar duplicada  │
│      ni badges de motor ni VoiceWaveRibbon decorativo en reposo)     │
├──────────────────────────────────────────────────────────────────────┤
│ ChatComposer (.kite-composer-main--voice-active con borde sobrio)    │
│   ├─ <textarea> ("Escribir en la sesión de voz…" / parcial en vivo)  │
│   └─ VoiceModeFooterBar (barra única de `32px`):                     │
│      Izq: [● Estado en vivo] [Reconectar*]                           │
│      Der: [01:24*] [1.0x*] [🎙] [🔊] [Finalizar] (+ [↑] si hay texto)│
└──────────────────────────────────────────────────────────────────────┘
```

---

## Specs

- **S1 — Eliminación del Orbe y Anillos del Escenario de Voz (`SingleThreadPane.tsx`, `chat-core.css`)**:
  - Verbatim:
    > "Tomar el relevamiento previo de los componentes del modo voz y diseñar un ODD para simplificar y mejorar su visualización: eliminar el orbe, rediseñar la barra inferior de controles (estado en vivo, micrófono, audio y finalizar) y limpiar los demás elementos visuales."
  - Behavior:
    1. **Retiro completo del orbe en Thread Voice Mode (`SingleThreadPane.tsx`)**: eliminar el montaje de `<ZedOrb />`, `.chat-voice-stage__frame` y sus 4 capas decorativas (`.chat-voice-stage__halo`, `.chat-voice-stage__orbit`, `.chat-voice-stage__sonar`, `.chat-voice-stage__reticle`), así como el estado local exclusivo de la figura (`voiceFigure`, `voiceOrbState`) en `SingleThreadPane.tsx`. No se inicializa ningún contexto WebGL2 del orbe dentro de `Thread`.
    2. **Hero vacío sobrio (`.chat-draft-hero--voice`)**: mientras `isDraft && isVoiceActiveHere`, conservar una composición centrada y limpia integrada con el lenguaje visual de Kite:
       - Eyebrow compacto de estado (`[data-testid="thread-voice-eyebrow"]`, `--vl-control-sm` `26px`, `rounded-pill`) con punto de estado semántico y etiqueta en español (`"SESIÓN DE VOZ · EN VIVO"`, `"MICRÓFONO EN PAUSA"`, `"TRANSCRIBIENDO VOZ"`, `"COORDINANDO EN KITE"`, `"RESPONDIENDO EN VOZ ALTA"`).
       - Titular `<h1>` con tipografía directa del tema (`var(--text-primary)`, sin degradado `background-clip: text`), subtítulo breve de una línea y los 3 chips rápidos (`.chat-voice-prompt-chip`, `32px` `--vl-control-md`, `rounded-pill`, superficie estándar sin `backdrop-filter`).
    3. **Alcance explícito respecto al modo `Code`**: la cápsula flotante en modo `Code` (`ArgosStrip.tsx`, oculta en Thread vía `hideFloatingOrb`) y la vista de configuración en Ajustes (`ArgosPersonaSection.tsx`) no se modifican en esta fase salvo confirmación explícita del usuario de retirar también el orbe flotante fuera de `Thread`.
  - Checks:
    - `SingleThreadPane.test.tsx` y `ThreadVoiceMode.test.tsx` verifican que activar Voice Mode en un hilo vacío no renderiza `ZedOrb`/`ArgosOrb` ni `.chat-voice-stage__frame`, y mantiene visibles `[data-testid="thread-voice-hero"]`, `[data-testid="thread-voice-eyebrow"]` y `[data-testid="thread-voice-quick-prompts"]`.

- **S2 — Rediseño de la Barra Inferior de Controles (`VoiceModeFooterBar.tsx`, `ChatComposer.tsx`, `composer.css`)**:
  - Verbatim:
    > "rediseñar la barra inferior de controles (estado en vivo, micrófono, audio y finalizar)"
  - Behavior:
    1. **Estructura única y alineación estricta (`32px`)**: `VoiceModeFooterBar` reutiliza `.kite-composer-footer` con todos sus controles interactivos en altura estándar `32px` (`--vl-control-md`), radios `rounded-control` (`8px`) para botones/pill de estado y `rounded-pill` (`9999px`) para el botón `Finalizar` y el botón `Enviar`.
    2. **Clúster izquierdo — Estado en vivo limpio (`.kite-voice-status`)**:
       - Muestra un único indicador de estado claro y veraz (`data-testid="voice-live-status-pill"`): punto de estado semántico (`.kite-voice-status__dot`, color por `data-tone`: `listening`, `transcribing`, `thinking`, `speaking`, `paused`, `muted`) + etiqueta textual en español (`"Escuchando en vivo"`, `"Esperando tu respuesta…"`, `"Esperando tu confirmación…"`, `"Transcribiendo tu orden…"`, detalle de turno/`"Ejecutando en el espacio de trabajo…"`, `"Respondiendo en voz alta…"`, `"Preparando micrófono…"`, `"En pausa por dictado"`, `"Micrófono en pausa"`, `"Sin señal de micrófono"`).
       - Se retiran las barras animadas redundantes dentro de la pill de estado si compiten visualmente con el punto de estado, dejando una lectura limpia en una sola línea (`text-overflow: ellipsis`) más el botón condicional `Reconectar` (`32px`, `rounded-control`) cuando `micFlatlined && !micMuted && !isPausedForDictation`.
    3. **Clúster derecho — Micrófono, Audio, Finalizar y Envío Híbrido**:
       - **Botón Micrófono** (`32×32px`, `rounded-control`, `aria-pressed={voice.micMuted}`): alterna `voice.toggleMicMuted()`, diferenciando visualmente el estado silenciado con tokens `--status-failed` y manteniendo una superficie neutra/limpia cuando está activo.
       - **Botón Audio / Altavoz** (`32×32px`, `rounded-control`, `aria-pressed={voice.speakerMuted}`): ejecuta `ttsNarrator.stopWithRamp(20)` (fallback `ttsNarrator.stop()`) al silenciar y alterna `voice.toggleSpeakerMuted()`.
       - **Botón Finalizar** (`32px`, `rounded-pill`, `aria-label="Finalizar sesión de voz"`): rediseñado como botón claro y compacto con icono de colgar/cierre limpio + texto `"Finalizar"`. **Se elimina por completo** el `<canvas width={28} height={12}>` de 5 barras y su loop `requestAnimationFrame` dentro del botón. Al activarse, frena el TTS, cierra el socket persistente (`closePersistentTtsSocket?.()`) y llama a `voice.stopSession()` + `onEndSession?.()`.
       - **Coexistencia con borrador escrito (`hasDraftText`)**: cuando el usuario escribe texto en el `<textarea>` durante una sesión activa, el botón primario **Enviar** (`Enviar a la sesión de voz`, `32×32px`, `rounded-pill`) aparece en el clúster derecho **sin ocultar** los controles de llamada (`Micrófono`, `Audio`, `Finalizar`), permitiendo enviar texto o silenciar/finalizar la llamada en cualquier momento sin perder visibilidad ni provocar saltos de layout.
       - **Metadatos discretos unificados**: integrar de forma compacta el temporizador tabular (`mm:ss`, opcional cuando `startedAt` está presente) y el acceso a velocidad (`VoiceSpeedPopover` / ciclo) únicamente en esta barra cuando se retira `VoiceCallBar` (`S3`), manteniendo ocultos cualquier badge de nombre de asistente, modelo o motor TTS.
  - Checks:
    - `VoiceModeFooterBar.test.tsx`, `ThreadVoiceMode.test.tsx` y `AgentChatShell.test.tsx` verifican:
      - Presencia y `aria-pressed` de `Silenciar micrófono` / `Activar micrófono` y `Silenciar voz en altavoz` / `Activar voz en altavoz`.
      - Presencia de `Finalizar` sin ningún `<canvas>` hijo ni loop RAF interno.
      - Coexistencia de `Enviar a la sesión de voz` y `[data-testid="voice-call-controls"]` cuando `hasDraftText === true`.
      - Ausencia de badges de modelo, asistente o motor TTS.

- **S3 — Limpieza de los Demás Elementos Visuales (`SingleThreadPane.tsx`, `ChatComposer.tsx`, `VoiceTeleprompterDock.tsx`, `VoiceCallBar.tsx`, `ComposerVoiceGlow.tsx`, `chat-core.css`, `composer.css`, `VoiceTeleprompterDock.css`)**:
  - Verbatim:
    > "y limpiar los demás elementos visuales."
  - Behavior:
    1. **Eliminar la doble barra apilada y los badges técnicos del teleprompter**:
       - Retirar `VoiceCallBar` como barra de controles superior duplicada encima del composer (eliminando de la vista de conversación el timer duplicado, el pill `"Argos"`/`"Tú"` con ecualizador y los badges técnicos `"ElevenLabs"` / `"ElevenLabs Realtime"` / `"Voz local"`).
       - Simplificar `VoiceTeleprompterDock.tsx` en un bloque editorial liviano y silencioso en reposo:
         - Cuando el agente está en reposo escuchando (sin turno activo de transcripción, pensamiento ni texto hablado), **no** mostrar una segunda caja glass fija con `"Escuchando. Habla cuando quieras."` ni `VoiceWaveRibbon` (`68px`) arriba del composer — el estado `"Escuchando en vivo"` ya vive en la barra inferior `VoiceModeFooterBar`.
         - Mostrar el dock editorial únicamente cuando hay contenido vivo del agente para leer/seguir (`isTranscribing`, `isThinking`, `agentLines.length > 0` con karaoke sincronizado por audio, o un `statusHint` de error/aviso no bloqueante), con superficie limpia basada en tokens `--vl-surface-raised` / `--vl-stroke` (sin `VoiceWaveRibbon` decorativo en reposo ni en base, y sin botones de control duplicados).
    2. **Eliminar el fondo atmosférico del pane (`SingleThreadPane.tsx`, `chat-core.css`)**:
       - Retirar `.chat-voice-atmosphere` (`.chat-voice-atmosphere__aurora` con `filter: blur(18px)`, `.chat-voice-atmosphere__grid` de puntos de `22px` y `.chat-voice-atmosphere__vignette`) y las clases de empuje asociadas (`.chat-thread-main--voice-active` vuelve a respetar el fondo limpio del workspace/tema sin texturas superpuestas).
    3. **Eliminar el glow WebGL2 secundario y el borde cónico giratorio (`ChatComposer.tsx`, `ComposerVoiceGlow.tsx`, `composer.css`)**:
       - Retirar `<ComposerVoiceGlow />` de `ChatComposer.tsx` (eliminando su contexto WebGL2, lóbulos, halftone y `.kite-composer-voice-ring`) y limpiar las variables inline `--voice-deep-rgb` / `--voice-core-rgb` / `--voice-glint-rgb` / `--voice-energy` si dejan de consumirse en el stage del composer.
       - Simplificar `.kite-composer-main--voice-active` en `composer.css`: eliminar `@property --kite-voice-beam-angle`, `@keyframes kite-voice-beam-spin` y el pseudo-elemento `::before` giratorio; usar un contenedor limpio coherente con `.kite-composer-main` (`border-radius: var(--card-radius, 12px)`) y un acento de borde sutil de estado activo (`color-mix(in srgb, var(--accent) 34%, var(--glass-border))` en escucha/habla, o `--status-failed` atenuado en silencio) sin `backdrop-filter: blur(26px)` pesado ni sombras coloreadas excesivas.
    4. **Paridad en `Thread` y `Agent`**: al residir `VoiceModeFooterBar` y la superficie del composer en `ChatComposer.tsx`, tanto `SingleThreadPane.tsx` (`Thread`) como `AgentChatShell.tsx` (`Agent`) reflejan automáticamente el mismo diseño limpio sin configuraciones divergentes.
  - Checks:
    - `ThreadVoiceMode.test.tsx` y `VoiceTeleprompterDock.test.tsx` verifican que no se monta `[data-testid="voice-speaking-glow"]` ni `[data-testid="voice-stage-atmosphere"]`, que `VoiceTeleprompterDock` no ocupa espacio ocioso cuando no hay transcripción/pensamiento/respuesta/aviso activo, y que sí muestra karaoke legible cuando el agente habla o `"Pensando"` / `"Transcribiendo tu voz"` en turno activo.
    - `npm run verify:design` reporta `0` errores y `0` violaciones de radios/alturas/colores en todos los archivos modificados.

- **S4 — Actualización de Pruebas, Auditoría Visual CDP y Calidad (`scripts/e2e/specs/`)**:
  - Behavior:
    - Actualizar los tests unitarios existentes que aún afirman selectores retirados (`ComposerVoiceGlow` en `ThreadVoiceMode.test.tsx`, `<canvas>` o reemplazo completo de controles al tipear en `VoiceModeFooterBar.test.tsx`, estado idle de `VoiceTeleprompterDock.test.tsx`).
    - Actualizar `scripts/e2e/specs/voice-mode.e2e.mjs` y `scripts/e2e/specs/voice-visual-matrix.e2e.mjs` para verificar el layout simplificado (0 orbe WebGL, 0 doble barra, 0 glow WebGL, barra inferior única con coexistencia de controles al tipear, cero solapamientos y cero overflow horizontal) en **Dark** y **Light** a **`1366×840`** y **`960×680`**.
    - Ejecutar Tier 3 completo (`npm run verify:gate -- --tier large --spec voice-mode --spec voice-visual-matrix`) e inspección visual independiente de todas las capturas PNG generadas.
  - Checks: `npx tsc --noEmit` (0 errores), Vitest suites en verde, `npm run verify:ipc` PASS, `npm run verify:design` PASS, `node .kite/sanitizer/audit-references.mjs --check` limpio, `verify:gate` `VERDICT: PASS` y `APPROVE` del Verifier independiente.

- **S5 — Paridad Real de Tarjetas de Subagentes en Modo Voz (`SubagentActivityCard` & `SubagentGroupRow` en vivo, Cascaded + Realtime S2S)**:
  - Verbatim:
    > "Por ejemplo, en el modo de voz, por voice mode. La ejecución o lanzamiento de subagentes no se ve tan tan bien como en el triad normal. Quiere decir eh, no se muestra como que se lanzaron, sino que uno puede acceder a la parte de agents y ve literalmente de qué se lanzaron los, agentes. Pero claro, no se muestran como en un thread normal."
  - Behavior:
    1. **Persistencia previa de hilos borrador (`SingleThreadPane.tsx`, `AgentChatShell.tsx`)**: al activar `startVoiceMode` sobre un hilo borrador efímero (`draft-*`), resolver `await onEnsurePersistedThread(targetId)` antes de `voiceSessionStore.startSession(persistedId, 'thread')` para que `dispatch_run` reciba siempre un `parent_thread_id` persistido real tanto en Cascaded como en Realtime S2S (eliminando subagentes huérfanos).
    2. **Emisión en vivo de `subagentItemUpserted` para hilos sin turno proveedor activo (`src-tauri/src/chat/subagents/spawn.rs`, `src-tauri/src/chat/subagents/lifecycle.rs`, `src/components/views/chat/hooks/useSubagentEvents.ts`)**: cuando `spawn_child_subagent_thread` inserta el ítem canónico `dispatch-subagent-<child_id>` (`toolKind: "subagent"`) en `parent["items"]` (y cuando `sync_child_thread_to_parent` alcanza un estado terminal) y el hilo padre no tiene un `live_turn` de proveedor activo (caso Modo Voz), emitir `chat-subagent-event` con `kind: "subagentItemUpserted"` para que `applySubagentEvent` lo inserte/actualice al instante en `thread.items` (deduplicado por `id`/`childThreadId`) sin alterar hilos normales.
    3. **Proyección canónica de subagentes en `voiceTranscript.ts` y `spawnSubagent.ts`**: incluir `task` en `receipt.data` de `spawn_subagent`; proyectar recibos `spawn_subagent` (no terminal) y recibos `confirm_proposal` cuyo `delegatedReceipt` sea `spawn_subagent` como `ChatItem` canónicos `toolKind: 'subagent'` con `subagentMeta` completo (renderizando `<SubagentActivityCard>` y agrupando 2+ en `<SubagentGroupRow>` igual que un thread normal), deduplicándolos limpiamente contra los ítems vivos del proveedor en `mergeTimeline` y proyectando cualquier `SubagentRun` activo sin tarjeta en hilos de voz (`projectUnmatchedVoiceSubagentRuns`).
    4. **Paridad de recibos en Realtime S2S (`realtimeBridge.ts`, `ArgosStrip.tsx`)**: propagar `execRes.receipts` desde `RealtimeVoiceBridge.handleToolCallEvent` vía `onToolExecuted` hacia `ArgosStrip.tsx` para persistirlos en el turno de `voiceSessionStore` inmediatamente tras `call_thinker_agent` / `spawn_subagent`.
  - Checks: Cargo (`chat::subagents`), Vitest (`ThreadVoiceMode.test.tsx`, `useSubagentEvents.test.ts`, `SingleThreadPane.test.tsx`, `realtimeBridge.test.ts`, `ZedStrip.test.tsx`), `tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, y `VOICE-MODE-01` CDP E2E confirmando `<SubagentActivityCard>` visible en el timeline de voz.

---

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `delegated (hydrogen)`): **Eliminar el orbe y anillos decorativos de Thread Voice Mode** (`src/components/views/chat/SingleThreadPane.tsx`, `src/components/views/chat/styles/chat-core.css`) — retirados `<ZedOrb />`, `.chat-voice-stage__frame` (`__halo`, `__orbit`, `__sonar`, `__reticle`), `voiceFigure`/`voiceOrbState`, y simplificado `.chat-draft-hero--voice` con eyebrow limpio, titular directo del tema y chips rápidos tokenizados.
- [x] **T2** (`S2`, Risk: `none`, route: `delegated (hydrogen)`): **Rediseñar la barra inferior de controles** (`src/components/views/chat/composer/VoiceModeFooterBar.tsx`, `src/components/views/chat/ChatComposer.tsx`, `src/components/views/chat/composer/composer.css`) — consolidada la pill de estado sin barras redundantes, removida la compuerta `hideVoiceFooterSpeedControl`, integrados `startedAt` (`mm:ss`) y `VoiceSpeedPopover` en la barra única de `32px`, y mantenidos visibles los controles de llamada junto a `Enviar` cuando `hasDraftText === true`.
- [x] **T3** (`S3`, Risk: `none`, route: `delegated (hydrogen)`): **Limpiar capas visuales competitivas y unificar la superficie sobre el composer** (`src/components/views/chat/SingleThreadPane.tsx`, `src/components/views/chat/ChatComposer.tsx`, `src/components/views/chat/composer/VoiceTeleprompterDock.tsx`, `src/components/views/chat/composer/VoiceTeleprompterDock.css`, `src/components/views/chat/styles/chat-core.css`, `src/components/views/chat/composer/composer.css`) — retirados `.chat-voice-atmosphere`, `<ComposerVoiceGlow />`, `--kite-voice-beam-angle`/`::before`, `<VoiceCallBar />`, `<VoiceWaveRibbon />` y listeners ociosos; `VoiceTeleprompterDock` retorna `null` en reposo preservando transcripción/pensamiento/karaoke/`statusHint`/`micPrompt`/`linkPhase`.
- [x] **T4** (`S1`–`S4`, Risk: `item 6 (actualización de contratos de pruebas unitarias y selectores E2E CDP)`, route: `delegated (hydrogen)`): **Actualizar pruebas unitarias y specs E2E CDP** (`VoiceModeFooterBar.test.tsx`, `ThreadVoiceMode.test.tsx`, `VoiceTeleprompterDock.test.tsx`, `SingleThreadPane.test.tsx`, `voice-mode.e2e.mjs`, `voice-visual-matrix.e2e.mjs`) — Vitest `5 files / 109 tests passed`, `tsc` `0`, `verify:design` `0` errores.
- [x] **T5** (`S1`–`S4`, Risk: `none`, route: `inline + independent verifier`): **Verificación Tier 3, Auditoría Visual (Dark/Light `1366×840` y `960×680`) y Cierre ODD** — `npx tsc --noEmit` (`0`), Vitest (`5 files / 109 tests passed`), `npm run verify:ipc` (`PASS`), `npm run verify:design` (`PASS`, `0` errores), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`), `vite build` (`PASS`), Desktop CDP E2E `node scripts/e2e/run.mjs --spec voice-mode --spec voice-visual-matrix` (`2/2 passed: VOICE-MODE-01, VOICE-VISUAL-MATRIX-01`), e Independent Visual Verifier **`APPROVE`** en las 6 capturas PNG (`Dark`/`Light`, `1366×840` y `960×680`).
- [x] **T6** (`S5`, Risk: `item 3, item 4 (subagent live event contract & voice/provider timeline deduplication)`, route: `inline`): **Paridad real de `<SubagentActivityCard>` / `<SubagentGroupRow>` en Modo Voz (Cascaded + Realtime S2S)** — `subagentItemUpserted` en spawn y cierre terminal para hilos padre sin `live_turn` (`spawn.rs`, `lifecycle.rs`, `useSubagentEvents.ts`), persistencia previa de `draft-*` al iniciar voz (`SingleThreadPane.tsx`, `AgentChatShell.tsx`), proyección canónica `toolKind: 'subagent'` para `spawn_subagent` y `confirm_proposal(subagent)` + `projectUnmatchedVoiceSubagentRuns` (`voiceTranscript.ts`, `spawnSubagent.ts`), y propagación de recibos Realtime (`realtimeBridge.ts`, `ArgosStrip.tsx`). Verificado tras la última edición: `tsc --noEmit` (`0`), Vitest (`7 files / 143 tests passed`), Cargo (`chat::subagents::spawn::tests` `3/3`, `sync_child_thread_to_parent` `4/4`), `vite build` (`PASS`), `verify:ipc` (`PASS`), `verify:design` (`PASS`), `audit-references.mjs --check` (`[AUDIT CLEAN]`), y Desktop CDP E2E `VOICE-MODE-01` (`1/1 passed` contra binario recién enlazado con `dist/` fresco; inspección visual de `03-voice-timeline-ordered.png` confirma `<SubagentActivityCard>` vivo con spinner/modelo/chevron sin fila duplicada de confirmación y badge `1 subagent` en sidebar).

---

## Log

- **L1 (2026-11-29 — Creación del ODD desde el relevamiento previo)**:
  > "Tomar el relevamiento previo de los componentes del modo voz y diseñar un ODD para simplificar y mejorar su visualización: eliminar el orbe, rediseñar la barra inferior de controles (estado en vivo, micrófono, audio y finalizar) y limpiar los demás elementos visuales."
  - Basado en el relevamiento previo (`Explorer`, thread `e1db86d1-df5e-4ecb-ac75-9433719cfa7b`) e inspección directa de `SingleThreadPane.tsx`, `AgentChatShell.tsx`, `ChatComposer.tsx`, `VoiceModeFooterBar.tsx`, `VoiceTeleprompterDock.tsx`, `VoiceCallBar.tsx`, `VoiceWaveRibbon.tsx`, `ComposerVoiceGlow.tsx`, `ArgosStrip.tsx`, `chat-core.css`, `composer.css`, `VoiceTeleprompterDock.css`, `voice-mode.e2e.mjs` y `voice-visual-matrix.e2e.mjs`.
  - Creado `odd/tasks/voice-mode-visual-simplification.md` (`S1–S4`, `T1–T5`) en modo planificación sin modificar código fuente. Queda pendiente la confirmación/autorización del usuario para iniciar `T1–T5` (incluyendo confirmar si `ArgosStrip` en modo `Code` conserva su orbe flotante actual).
- **L2 (2026-12-06 — Autorización de ejecución en modo Canary)**:
  > "Mm, diría que todo. Nos sirven bastante. La uno en cierto modo sí, lo de quitar el orbe. Es algo que sí quiero hacer. Em, bueno, quiero que continuemos."
  - Confirmado el alcance de `T1–T5` en `Thread` y `Agent` (manteniendo `ArgosStrip` en modo `Code` y `TitleBar.tsx` fuera de alcance). Verificado en código base que `VoiceModeFooterBar.tsx` ya reemplazó el `<canvas>` de `Finalizar` por icono SVG, mientras siguen activos `<ZedOrb />`, `.chat-voice-atmosphere`, `<ComposerVoiceGlow />`, `--kite-voice-beam-angle`, `<VoiceCallBar />`, `<VoiceWaveRibbon />` en reposo y el ocultamiento de controles al tipear (`hasDraftText`).
- **L3 (2026-12-06 — Cierre completo `T1–T5` con Verificación Tier 3 e Inspección Visual)**:
  - Debate ciego pre-build (`Judge A: APPROVE 9/10`; `Judge B` integró 2 guardas: retirar `hideVoiceFooterSpeedControl` + pasar `startedAt` a `VoiceModeFooterBar`, y garantizar `min-width: 0` / `ellipsis` en `.kite-voice-status` a `960×680`).
  - Implementación y verificación final tras última edición: `npx tsc --noEmit` (`0`), Vitest (`5 files / 109 tests passed`), `verify:ipc` (`PASS`), `verify:design` (`PASS`, `0` errores), `audit-references.mjs --check` (`[AUDIT CLEAN]`), `vite build` (`PASS`), Desktop CDP E2E `VOICE-MODE-01` + `VOICE-VISUAL-MATRIX-01` (`2/2 passed`, artefactos `test-results/e2e/2026-12-07T03-22-18-311Z/`), Independent Code Verifier (`APPROVE`) e Independent Visual Verifier (`APPROVE` en los 6 PNGs Dark/Light `1366×840` y `960×680`).
- **L4 (2026-12-07 — Corrección post-prueba en vivo: paridad de tarjetas de subagentes en Modo Voz)**:
  > "Okey, mira, perfecto. La verdad es que lo que me sí me gustaron, pero hay algunas cosas que me gustaría llegar a corregir. Por ejemplo, en el modo de voz, por voice mode. La ejecución o lanzamiento de subagentes no se ve tan tan bien como en el triad normal. Quiere decir eh, no se muestra como que se lanzaron, sino que uno puede acceder a la parte de agents y ve literalmente de qué se lanzaron los, agentes. Pero claro, no se muestran como en un thread normal."
  - Auditoría de causa raíz en código real confirmó 4 brechas simultáneas: (1) `SingleThreadPane.tsx:934-939` y `AgentChatShell.tsx:1048-1053` iniciaban Voice Mode sobre `draft-*` sin esperar `onEnsurePersistedThread`, desvinculando `parent_thread_id` en Rust; (2) `src-tauri/src/chat/subagents/spawn.rs:510-519` solo empujaba `upsert` de `tool_item` cuando había un `live_turn` de proveedor activo, dejando `thread.items` vacío en Modo Voz; (3) `voiceTranscript.ts:378-402` proyectaba `spawn_subagent` como `dynamicToolCall` plano y no desenvolvía `confirm_proposal.data.delegatedReceipt`; y (4) `RealtimeVoiceBridge.handleToolCallEvent` nunca notificaba `execRes.receipts` a `ArgosStrip.tsx`. Añadidos `S5` y `T6` para resolver las 4 causas de raíz.
- **L5 (2026-12-07 — Cierre verificado `T6` con `VOICE-MODE-01` sobre binario y `dist/` frescos)**:
  - Cerrado `T6` tras verificar `tsc --noEmit` (`0`), Vitest `7 files / 143 tests passed` (`ThreadVoiceMode`, `SingleThreadPane`, `useSubagentEvents`, `SubagentActivityCard`, `AgentChatShell`, `realtimeBridge`, `ZedStrip`), Cargo (`chat::subagents::spawn::tests` `3/3` + `sync_child_thread_to_parent` `4/4`), `vite build` (`PASS`), `verify:ipc` (`PASS`), `verify:design` (`PASS`), `audit-references.mjs --check` (`[AUDIT CLEAN]`), y `VOICE-MODE-01` (`1/1 passed`, artefactos `test-results/e2e/2026-12-07T11-54-56-347Z/VOICE-MODE-01/03-voice-timeline-ordered.png`) confirmando visualmente una única `<SubagentActivityCard>` viva e inspeccionable (`button.chat-subagent-card[data-subagent-id]`), orden cronológico `user -> SubagentActivityCard -> assistant`, ausencia de fila redundante `Propuesta confirmada` y badge `1 subagent` en la barra lateral.
