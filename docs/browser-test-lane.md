# Carril navegador (Browser QA Lane)

Kite **instalable** y `npm run tauri dev` no cambian. Para pruebas rápidas con agentes en el carril navegador mock:

```bash
npm run dev:browser
```

- UI: http://127.0.0.1:1430
- API IPC mock: http://127.0.0.1:1421
- Modo Agent: solo **Antigravity** (fixture)
- Asistente operador: planificador **local** (heurístico), sin API keys

## Smoke automatizado (Playwright)

Con `npm run dev:browser` en marcha:

```bash
npm run verify:browser:smoke
```

Para verificación real sobre la aplicación de escritorio Tauri WebView2 por CDP, usar `npm run verify:desktop:e2e` (ver `docs/qa/catalog.md`).

## Buenas prácticas de automatización en navegador

Para pruebas automatizadas contra la interfaz de Kite conviene empezar con selectores estables (`data-testid`, `aria-label`) y snapshots estructurados del DOM/accesibilidad.

## Recorrido — resumen de sesión / agente (terminales)

1. En el asistente: `abre 2 terminales con antigravity` → deben aparecer paneles **Orion** y **Nova** en modo Code.
2. Luego: `resume qué dijo el agente Nova` o `qué está haciendo Orion`.
3. En `[data-testid="zed-status"]` debe aparecer texto basado en el **buffer de terminal** (en carril navegador es simulado pero coherente; con planificador local también resume).

Automatizado en `npm run verify:browser:smoke` (segunda fase).

## Recorrido 1 — Asistente operador

1. Abrir http://127.0.0.1:1430 (el asistente debería abrirse solo).
2. En la píldora flotante, usar el **campo de texto visible** bajo el orbe (solo en carril navegador).
3. Escribir en `[data-testid="zed-input"]` → clic en `[data-testid="zed-send"]`.
4. Afirmar en `[data-testid="zed-status"]` texto de etapa o respuesta (p. ej. "Listo", recibo heurístico).

## Recorrido 2 — Agent (Antigravity)

1. Confirmar modo **Agent** en el toggle «Work mode» (`aria-label="Work mode"`, botón «Agent»).
2. Ver agente **Antigravity** en la barra lateral.
3. Abrir o crear chat; escribir en `[data-testid="agent-chat-input"]`.
4. Clic en `[data-testid="agent-chat-send"]`.
5. Ver mensaje del asistente con prefijo `[Antigravity]` (respuesta simulada del mock).

## Límites del carril

- Terminales ConPTY, WebView2 embebido, updater y vault nativo: no disponibles.
- Acciones del operador que abren terminal real se simulan o fallan con recibo parcial según el mock.
