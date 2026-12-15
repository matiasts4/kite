import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadZedMemoryNotes, saveZedMemoryNotes, type ZedMemoryNote } from '../operatorConfig';
import {
  buildOperatorPromptParts,
  buildOperatorPromptPartsAsync,
  buildOperatorSystemPrompt,
} from './prompt';

/** Stable notes heading. Chat index text must not reuse this line. */
const NOTES_HEADING = 'NOTAS DE MEMORIA DEL ASISTENTE:';
const OTHER_CHAT_TRANSCRIPT =
  'CUERPO-DE-TRANSCRIPCION-ajena-9f3c: el otro chat decidió reescribir el índice completo.';

function installStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  });
  return store;
}

function dumpStorage(store: Map<string, string>): string {
  return JSON.stringify([...store.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

describe('buildOperatorSystemPrompt local notes', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = installStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes existing local notes in the live planner prompt and omits another chat transcript', () => {
    const notes: ZedMemoryNote[] = [
      {
        id: 'mem-powershell',
        content: 'El usuario prefiere terminales de PowerShell salvo que pida un agente.',
        createdAt: '2026-03-01T12:00:00.000Z',
        workspace: 'kite',
      },
      {
        id: 'mem-short',
        content: 'Las confirmaciones del asistente deben ser cortas.',
        createdAt: '2026-03-02T09:15:00.000Z',
      },
    ];
    saveZedMemoryNotes(notes);
    store.set('kite.chat.transcript.other', OTHER_CHAT_TRANSCRIPT);

    const prompt = buildOperatorSystemPrompt({
      workspaceName: 'kite',
      workspacePath: 'C:/kite',
      mode: 'code',
    });

    expect(prompt).toContain(NOTES_HEADING);
    const firstNote = prompt.indexOf(notes[0].content);
    const secondNote = prompt.indexOf(notes[1].content);
    expect(firstNote).toBeGreaterThanOrEqual(0);
    expect(secondNote).toBeGreaterThan(firstNote);
    expect(prompt).not.toContain(OTHER_CHAT_TRANSCRIPT);
    expect(prompt).not.toContain('CUERPO-DE-TRANSCRIPCION-ajena-9f3c');
  });

  it('omits the notes section when no notes are stored', () => {
    const prompt = buildOperatorSystemPrompt({
      workspaceName: 'kite',
      mode: 'code',
    });

    expect(prompt).not.toContain(NOTES_HEADING);
    expect(prompt).not.toContain('El usuario prefiere terminales de PowerShell');
  });

  it('leaves an existing note unchanged in storage after building the prompt', () => {
    const note: ZedMemoryNote = {
      id: 'mem-keep',
      content: 'No borrar esta nota al planificar.',
      createdAt: '2026-01-15T08:30:00.000Z',
      workspace: 'kite',
    };
    saveZedMemoryNotes([note]);
    store.set('kite.chat.transcript.other', OTHER_CHAT_TRANSCRIPT);
    const before = dumpStorage(store);

    buildOperatorSystemPrompt({ workspaceId: 'ws-1', mode: 'agents' });

    expect(dumpStorage(store)).toBe(before);
    expect(loadZedMemoryNotes()).toEqual([note]);
    expect(store.get('kite.chat.transcript.other')).toBe(OTHER_CHAT_TRANSCRIPT);
  });

  it('keeps the existing operator instructions and live terminal context', () => {
    const prompt = buildOperatorSystemPrompt({
      workspaceName: 'kite',
      workspacePath: 'C:/kite',
      mode: 'code',
      activeTerminals: [
        {
          sessionId: 'ses-1',
          title: 'shell',
          engine: 'powershell',
          state: 'activo',
        },
      ],
    });

    expect(prompt).toContain('Responde SIEMPRE con un ÚNICO objeto JSON válido.');
    expect(prompt).toContain('Proyecto actual: "kite"');
    expect(prompt).toContain('ID="ses-1"');
    expect(prompt).toContain('Motor=powershell');
    expect(prompt).toContain('launch_thread');
  });

  it('injects chatReach index and read context when provided', () => {
    const promptWithIndex = buildOperatorSystemPrompt(undefined, {
      kind: 'index',
      entries: [
        { id: 'chat-antigravity', title: 'Plan de Auth', cli: 'antigravity', lastDecision: 'Aprobado' },
      ],
      text: 'Plan de Auth (antigravity)',
    });
    expect(promptWithIndex).toContain('ÍNDICE DE CONVERSACIONES Y CHATS (CLIs / HILOS DISPONIBLES):');
    expect(promptWithIndex).toContain('Plan de Auth [Motor: antigravity, ID: chat-antigravity]: Aprobado');

    const promptWithRead = buildOperatorSystemPrompt(undefined, {
      kind: 'read',
      entry: { id: 'chat-antigravity', title: 'Plan de Auth', cli: 'antigravity' },
      body: 'Usuario: ¿Cómo va el backend?\nAsistente: Todo listo.',
      text: 'Plan de Auth\nUsuario: ¿Cómo va el backend?\nAsistente: Todo listo.',
    });
    expect(promptWithRead).toContain('CONTENIDO DE LA CONVERSACIÓN CONSULTADA (Plan de Auth - antigravity):');
    expect(promptWithRead).toContain('Usuario: ¿Cómo va el backend?');
  });

  it('includes measured conversational summary rules, ODD-first delegation, and active voice context (S9, S10)', () => {
    const prompt = buildOperatorSystemPrompt({
      workspaceName: 'kite',
      mode: 'thread',
      voiceSessionActive: true,
      boundThreadId: 'thread-voice-1',
    });

    expect(prompt).toContain('RESUMEN HABLADO MEDIDO');
    expect(prompt).toContain('ORQUESTACIÓN Y TENDENCIA ODD-FIRST');
    expect(prompt).toContain('"oddMode": true');
    expect(prompt).toContain('launch_agent');
    expect(prompt).toContain('spawn_subagent');
    expect(prompt).toContain('Modo actual: thread');
    expect(prompt).toContain('Sesión de voz activa: sí (Hilo de voz: thread-voice-1)');
  });

  it('uses Argos as default identity, splits static cacheable prefix from dynamic tail, and injects DraftTaskProposal', async () => {
    const parts = buildOperatorPromptParts(
      {
        workspaceId: 'ws-kite',
        workspaceName: 'kite',
        mode: 'thread',
        voiceSessionActive: true,
        boundThreadId: 'thr-argos-1',
      },
      undefined,
      {
        draftProposal: {
          proposalId: 'prop-1',
          status: 'awaiting_confirmation',
          targetKind: 'subagent',
          title: 'Revisar auth',
          taskBrief: 'Inspeccionar el flujo de login y reportar hallazgos.',
          provider: 'claude',
          role: 'Explorer',
          mode: 'explore',
          questionForUser: '¿Lo lanzo con Claude?',
          revision: 1,
          createdAt: 1000,
          updatedAt: 1000,
        },
      }
    );

    expect(parts.staticPrefix).toContain('Eres Argos');
    expect(parts.staticPrefix).toContain('FLUJO CONSULTIVO MULTI-TURNO');
    expect(parts.staticPrefix).toContain('propose_task');
    expect(parts.staticPrefix).toContain('stay_silent');
    expect(parts.staticPrefix).not.toContain('thr-argos-1');
    expect(parts.dynamicTail).toContain('PROPUESTA DE TAREA ACTIVA');
    expect(parts.dynamicTail).toContain('Revisar auth');
    expect(parts.dynamicTail).toContain('Resumen compacto kite-ctx:');

    const asyncParts = await buildOperatorPromptPartsAsync({
      workspaceName: 'kite',
      mode: 'thread',
    });
    expect(asyncParts.staticPrefix).toContain('Eres Argos');
    expect(asyncParts.dynamicTail).toContain('Proyecto actual: "kite"');
  });

  it('omits duplicated JSON schema & few-shot examples when nativeToolsEnabled=true and keeps staticPrefix byte-identical across turns (S2/T2)', () => {
    const legacy = buildOperatorPromptParts({ workspaceName: 'kite', mode: 'thread' }, undefined, {
      nativeToolsEnabled: false,
    });
    const turn1 = buildOperatorPromptParts(
      {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        gitBranch: 'feat/response-thread',
        mode: 'thread',
        activeTerminals: [{ sessionId: 's1', engine: 'grok', who: 'Orion', state: 'running' }],
      },
      undefined,
      { nativeToolsEnabled: true }
    );
    const turn2 = buildOperatorPromptParts(
      {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        gitBranch: 'main',
        mode: 'code',
        activeTerminals: [
          { sessionId: 's1', engine: 'grok', who: 'Orion', state: 'idle' },
          { sessionId: 's2', engine: 'claude', who: 'Nova', state: 'running' },
        ],
        draftProposal: {
          proposalId: 'prop-99',
          status: 'awaiting_confirmation',
          targetKind: 'subagent',
          title: 'Refactor auth',
          taskBrief: 'Inspect auth',
          revision: 2,
        },
      },
      undefined,
      { nativeToolsEnabled: true }
    );

    expect(turn1.staticPrefix).toBe(turn2.staticPrefix);
    expect(turn1.staticPrefix).not.toContain('ESQUEMA JSON PERMITIDO:');
    expect(turn1.staticPrefix).not.toContain('EJEMPLOS DE REFERENCIA:');
    expect(turn1.staticPrefix.length).toBeLessThan(legacy.staticPrefix.length * 0.65);
    expect(turn2.dynamicTail).toContain('Nova');
    expect(turn2.dynamicTail).toContain('Refactor auth');
  });

  it('guides 3-tier orchestration without hardcoded model IDs and injects configured tiers & projectPulse without duplicating roster', () => {
    const turnA = buildOperatorPromptParts(
      {
        workspaceId: 'ws-kite',
        workspaceName: 'kite',
        mode: 'thread',
        configuredOrchestrator: { provider: 'antigravity', model: 'orch-configured-x', effort: 'high' },
        configuredWorker: { provider: 'antigravity', model: 'worker-configured-y', effort: 'low' },
        projectPulse: 'ODD: sample (2/3) | Commits: abc123 feat | Dirty(2): src/lib:2',
        activeThreads: [
          { id: 'th-1', title: 'Hilo Arquitectura', provider: 'antigravity', status: 'running', updatedAtUnixMs: 500 },
        ],
        activeSubagents: [
          { id: 'sb-1', role: 'UniqueWorkerRole', provider: 'antigravity', status: 'running', updatedAtUnixMs: 400 },
        ],
      } as any,
      undefined,
      { nativeToolsEnabled: true }
    );
    const turnB = buildOperatorPromptParts(
      {
        workspaceId: 'ws-kite',
        workspaceName: 'kite',
        mode: 'thread',
        configuredOrchestrator: { provider: 'grok', model: 'other-orch', effort: null },
        projectPulse: 'ODD: other (1/1)',
      } as any,
      undefined,
      { nativeToolsEnabled: true }
    );

    expect(turnA.staticPrefix).toBe(turnB.staticPrefix);
    expect(turnA.staticPrefix).toContain('tier');
    expect(turnA.staticPrefix).not.toMatch(/gemini-4-neon|gemini-4-hydrogen|gemini-3\.8-flash/i);
    expect(turnA.dynamicTail).toContain('orch-configured-x');
    expect(turnA.dynamicTail).toContain('worker-configured-y');
    expect(turnA.dynamicTail).toContain('Pulso del proyecto: ODD: sample (2/3)');
    // Active subagent role appears once cleanly (not duplicated in Resumen compacto kite-ctx + rosterSection)
    expect(turnA.dynamicTail.split('UniqueWorkerRole').length - 1).toBe(1);
    // CLI planner prompt (nativeToolsEnabled: false) aligns MOTOR Y CANAL POR DEFECTO & JSON schema with 3-tier rules
    const cliPrompt = buildOperatorPromptParts(
      { workspaceId: 'ws-kite', workspaceName: 'kite', mode: 'thread' },
      undefined,
      { nativeToolsEnabled: false }
    );
    expect(cliPrompt.staticPrefix).toContain('"tier": "worker" | "orchestrator"');
    expect(cliPrompt.staticPrefix).toContain('"tier": "orchestrator", "oddMode": true');
    expect(cliPrompt.staticPrefix).not.toMatch(/gemini-4-neon|gemini-4-hydrogen|gemini-3\.8-flash/i);
  });

  it('enforces qualitative voice responses without reciting filenames unless explicitly requested', () => {
    const nativePrompt = buildOperatorPromptParts(
      { workspaceId: 'ws-kite', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      undefined,
      { nativeToolsEnabled: true }
    );
    const cliPrompt = buildOperatorPromptParts(
      { workspaceId: 'ws-kite', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      undefined,
      { nativeToolsEnabled: false }
    );

    for (const p of [nativePrompt.staticPrefix, cliPrompt.staticPrefix]) {
      expect(p).toMatch(/cualitativa/i);
      expect(p).toMatch(/opciones concretas/i);
      expect(p).toMatch(/nombres de archivos/i);
      expect(p).toMatch(/pregunte expl[ií]citamente qu[eé] archivo es/i);
    }
  });

  it('S2: authorizes cross-project inspection and delegation via workspaceQuery/workspaceId without switch_workspace', () => {
    const parts = buildOperatorPromptParts({
      workspaceId: 'ws-kite',
      workspaceName: 'kite',
      mode: 'thread',
      registeredWorkspaces: [
        { id: 'ws-kite', name: 'kite', path: 'C:/Proyectos/kite', isActive: true },
        { id: 'ws-canto', name: 'canto-ui', path: 'C:/Proyectos/canto-ui', isActive: false },
      ],
    });

    expect(parts.staticPrefix).toMatch(/Workspaces registrados/i);
    expect(parts.staticPrefix).toMatch(/workspaceQuery/i);
    expect(parts.staticPrefix).toMatch(/workspaceId/i);
    expect(parts.staticPrefix).toMatch(/SIN pedir permiso/i);
    expect(parts.staticPrefix).toMatch(/SIN forzar "switch_workspace"/i);
    expect(parts.dynamicTail).toContain('Workspaces registrados (2): kite [id=ws-kite, activo], canto-ui [id=ws-canto]');
  });

  it('S1/T4: documents "preamble" streaming for non-destructive async plans and forbids it on stay_silent/destructive actions', () => {
    const nativePrompt = buildOperatorPromptParts(
      { workspaceId: 'ws-kite', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      undefined,
      { nativeToolsEnabled: true }
    );
    const cliPrompt = buildOperatorPromptParts(
      { workspaceId: 'ws-kite', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      undefined,
      { nativeToolsEnabled: false }
    );

    for (const p of [nativePrompt.staticPrefix, cliPrompt.staticPrefix]) {
      expect(p).toContain('"preamble"');
      expect(p).toContain('stay_silent');
      expect(p).toContain('close_terminals');
      expect(p).toContain('cancel_proposal');
      expect(p).toContain('approve_campaign_proposal');
    }
    expect(cliPrompt.staticPrefix).toContain('"preamble": "Opcional:');
  });

  it('S3/T4: skips specialist RESTRICCIÓN DE ALCANCE when boundAgentId is ARGOS_PRIMARY_AGENT_ID', () => {
    const argosParts = buildOperatorPromptParts({
      workspaceId: 'ws-kite',
      workspaceName: 'kite',
      mode: 'thread',
      boundAgentId: 'a1111111-1111-4111-8111-111111111111',
      boundAgentName: 'Argos',
      voiceSessionActive: true,
    });
    expect(argosParts.dynamicTail).not.toContain('RESTRICCIÓN DE ALCANCE');

    const specialistParts = buildOperatorPromptParts({
      workspaceId: 'ws-kite',
      workspaceName: 'kite',
      mode: 'thread',
      boundAgentId: 'agent-watchdog',
      boundAgentName: 'Sentinel Watchdog',
      voiceSessionActive: true,
    });
    expect(specialistParts.dynamicTail).toContain('RESTRICCIÓN DE ALCANCE');
  });

  it('S2: renders inspected existing-thread recent turns/recommendations in dynamicTail, deduplicates bound messages, and enforces pre-injection inspection rule', () => {
    const parts = buildOperatorPromptParts({
      workspaceId: 'ws-kite',
      workspaceName: 'kite',
      mode: 'thread',
      boundThreadId: 'thr-1',
      boundThreadRecentMessages: [
        { role: 'user', content: 'Dame recomendaciones para caché.' },
        { role: 'assistant', content: '1) TTL corto. 2) Invalidar en threads-changed.' },
      ],
      activeThreadContext: {
        threadId: 'thr-1',
        title: 'Argos Context Flow',
        status: 'pendingApproval',
        provider: 'claude',
        model: 'claude-sonnet-4',
        needsYou: true,
        pendingApprovalSummary: 'Ejecutar cargo test',
        recentTurns: [
          { role: 'user', text: 'Dame recomendaciones para caché.' },
          {
            role: 'assistant',
            text: '1) TTL corto de 4s. 2) Invalidar al emitir threads-changed. 3) Preservar recomendaciones previas antes de inyectar.',
          },
        ],
        source: 'stage',
        inspectedAt: Date.now(),
      },
    });

    expect(parts.staticPrefix).toMatch(/antes de responder o inyectar instrucciones en un hilo existente/i);
    expect(parts.dynamicTail).toContain('## Contexto del Hilo Existente Inspeccionado');
    expect(parts.dynamicTail).toContain('Argos Context Flow');
    expect(parts.dynamicTail).toContain('Aprobación pendiente: Ejecutar cargo test');
    expect(parts.dynamicTail).toContain('3) Preservar recomendaciones previas antes de inyectar.');
    expect(parts.dynamicTail).not.toContain('## Bound Thread Recent Messages');
  });
});
