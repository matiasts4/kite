import { describe, expect, it } from 'vitest';
import {
  classifyVoiceTurnTimelineVisibility,
  DEFAULT_REALTIME_SILENCE_MS,
  enforceSpokenWordBudget,
  EXTENDED_TALKER_THINKER_TOOLS,
  formatOneLineThinkerStatus,
  isThinkerDispatchReceipt,
  TALKER_MAX_SPOKEN_WORDS,
  THREAD_LOCAL_REALTIME_TOOLS,
  THINKER_DISPATCH_ACTION_TYPES,
} from './talkerThinkerProtocol';

describe('talkerThinkerProtocol — Spoken Budget, Scoping & Timeline Classifier', () => {
  it('exports canonical defaults and excludes cross-thread tools from THREAD_LOCAL_REALTIME_TOOLS', () => {
    expect(TALKER_MAX_SPOKEN_WORDS).toBe(150);
    expect(DEFAULT_REALTIME_SILENCE_MS).toBe(320);
    expect(THINKER_DISPATCH_ACTION_TYPES.has('steer_thinker_agent')).toBe(true);
    expect(THINKER_DISPATCH_ACTION_TYPES.has('cancel_thinker_agent')).toBe(true);

    expect(THREAD_LOCAL_REALTIME_TOOLS.has('open_browser')).toBe(true);
    expect(THREAD_LOCAL_REALTIME_TOOLS.has('control_dock')).toBe(true);
    expect(THREAD_LOCAL_REALTIME_TOOLS.has('peek_changes')).toBe(true);
    expect(THREAD_LOCAL_REALTIME_TOOLS.has('navigate_view')).toBe(false);
    expect(THREAD_LOCAL_REALTIME_TOOLS.has('control_thread_layout')).toBe(false);
    expect(THREAD_LOCAL_REALTIME_TOOLS.has('launch_thread')).toBe(false);
    expect(THREAD_LOCAL_REALTIME_TOOLS.has('search_threads')).toBe(false);

    const toolNames = EXTENDED_TALKER_THINKER_TOOLS.map((t) => t.name);
    expect(toolNames).toContain('call_thinker_agent');
    expect(toolNames).toContain('steer_thinker_agent');
    expect(toolNames).toContain('cancel_thinker_agent');
    expect(toolNames).toContain('set_progress_updates');
    expect(toolNames).toContain('hang_up');

    const steer = EXTENDED_TALKER_THINKER_TOOLS.find((t) => t.name === 'steer_thinker_agent');
    expect(steer?.parameters.required).toEqual(['instruction']);
    const cancel = EXTENDED_TALKER_THINKER_TOOLS.find((t) => t.name === 'cancel_thinker_agent');
    expect((cancel?.parameters.properties as Record<string, unknown>).silent).toBeDefined();
  });

  it('enforceSpokenWordBudget trims long Spanish text cleanly at sentence or clause boundaries', () => {
    const short = 'Todo listo en el proyecto actual. No hay errores pendientes.';
    expect(enforceSpokenWordBudget(short)).toBe(short);

    const sentences = [
      'Revisé el estado general del módulo de voz.',
      'La conexión principal funciona sin errores y el micrófono responde bien.',
      'Además confirmé que los cambios recientes no rompieron la navegación lateral.',
    ];
    const joined = sentences.join(' ');
    const trimmed = enforceSpokenWordBudget(joined, 20);
    expect(trimmed.split(/\s+/).length).toBeLessThanOrEqual(20);
    expect(trimmed).toBe(`${sentences[0]} ${sentences[1]}`);

    const longSingle =
      'El sistema inició la revisión completa de los contratos de audio, ajustó los tiempos de detección de silencio para responder más rápido, y dejó lista la cola de mensajes para las pruebas locales.';
    const trimmedClause = enforceSpokenWordBudget(longSingle, 14);
    expect(trimmedClause.split(/\s+/).length).toBeLessThanOrEqual(14);
    expect(trimmedClause.endsWith('.') || trimmedClause.endsWith('…')).toBe(true);
  });

  it('formatOneLineThinkerStatus strips paths, UUIDs, and CCR hashes and caps length at 96 chars', () => {
    const status = formatOneLineThinkerStatus(
      'Explorer',
      'Leyendo C:\\Users\\PC\\repo\\src\\app.ts id 123e4567-e89b-12d3-a456-426614174000 <<ccr:abcdef01>> con progreso estable'
    );
    expect(status.length).toBeLessThanOrEqual(96);
    expect(status).not.toContain('C:\\');
    expect(status).not.toContain('123e4567-e89b');
    expect(status).not.toContain('<<ccr:');
    expect(status).toContain('Explorer');

    const long = formatOneLineThinkerStatus('Auditoría', 'Analizando '.repeat(20));
    expect(long.length).toBeLessThanOrEqual(96);
    expect(long.endsWith('…')).toBe(true);
  });

  it('classifies Thinker dispatches and proactive reports as thinker_milestone, and routine Q&A/UI actions as teleprompter_only', () => {
    expect(
      isThinkerDispatchReceipt({ actionIdx: 0, type: 'spawn_subagent', ok: true, summaryEs: 'ok' })
    ).toBe(true);
    expect(
      isThinkerDispatchReceipt({ actionIdx: 0, type: 'steer_thinker_agent', ok: true, summaryEs: 'ok' })
    ).toBe(true);
    expect(
      isThinkerDispatchReceipt({
        actionIdx: 0,
        type: 'run_capability',
        ok: true,
        summaryEs: 'ok',
        data: { pack: 'threads', operation: 'send_message' },
      })
    ).toBe(true);
    expect(
      isThinkerDispatchReceipt({
        actionIdx: 0,
        type: 'run_capability',
        ok: true,
        summaryEs: 'ok',
        data: { pack: 'agents', operation: 'dispatch' },
      })
    ).toBe(true);
    expect(
      isThinkerDispatchReceipt({ actionIdx: 0, type: 'control_dock', ok: true, summaryEs: 'ok' })
    ).toBe(false);

    expect(
      classifyVoiceTurnTimelineVisibility({
        reply: 'Todo tranquilo por acá.',
        receipts: [{ actionIdx: 0, type: 'stay_silent', ok: true, summaryEs: '' }],
      })
    ).toBe('teleprompter_only');

    expect(
      classifyVoiceTurnTimelineVisibility({
        reply: 'Abrí el navegador en RightDock.',
        receipts: [{ actionIdx: 0, type: 'open_browser', ok: true, summaryEs: 'Abierto' }],
      })
    ).toBe('teleprompter_only');

    expect(
      classifyVoiceTurnTimelineVisibility({
        reply: 'Lancé un subagente explorador.',
        receipts: [{ actionIdx: 0, type: 'spawn_subagent', ok: true, summaryEs: 'Despachado' }],
      })
    ).toBe('thinker_milestone');

    expect(
      classifyVoiceTurnTimelineVisibility({
        isProactiveReport: true,
        reply: 'Orion terminó la revisión de pruebas.',
      })
    ).toBe('thinker_milestone');
  });
});
