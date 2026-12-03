import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planTurnLLM } from './llm';
import { runLedger } from '../runLedger';
import { OPERATOR_NATIVE_TOOLS } from '../contract';
import type { PlannerProvider, ProviderMessage } from '../providers/types';
import {
  ensureVoiceSessionPrewarmHook,
  getCachedLiveChatCatalog,
  invalidateChatCatalogCache,
  prewarmVoiceSession,
  resetSessionPrewarmForTests,
} from '../voice/sessionPrewarm';
import { CliPlannerProvider } from '../providers/cli';
import { saveOperatorConfig } from '../operatorConfig';
import { voiceSessionStore } from '../voice/voiceSessionStore';
import * as ipc from '../../ipc';

vi.mock('../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../ipc')>('../../ipc');
  return {
    ...actual,
    invokeCommand: vi.fn().mockResolvedValue({ success: true, status: 200, body: '{}' }),
    isTauriEnvironment: vi.fn(() => false),
    listChatSummaries: vi.fn().mockResolvedValue([
      {
        id: 'chat-1',
        title: 'Auth thread',
        provider: 'claude',
        status: 'completed',
        updatedAtUnixMs: 1000,
        workspaceId: 'ws-1',
      },
    ]),
  };
});

describe('planTurnLLM — KV-Cache Split, Tool Pruning, History Compaction & Prewarm (S2/T2)', () => {
  beforeEach(() => {
    localStorage.clear();
    runLedger.clearHistory();
    resetSessionPrewarmForTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    runLedger.clearHistory();
    resetSessionPrewarmForTests();
    voiceSessionStore.clearDraftProposal('thr-echo-fallback');
  });

  it('keeps messages[0] byte-identical across turns and places dynamicTail in a trailing context block', async () => {
    const capturedCalls: Array<{ messages: ProviderMessage[]; tools?: unknown[] }> = [];
    const mockProvider: PlannerProvider = {
      id: 'opencode',
      plan: vi.fn(async (messages, opts) => {
        capturedCalls.push({ messages, tools: opts?.tools });
        return {
          rawText: JSON.stringify({
            answer: 'Todo en orden por acá.',
            reply: 'Todo en orden por acá.',
            actions: [],
          }),
          latencyMs: 120,
          model: 'deepseek-v4.1-flash',
          tokenCounts: { prompt: 500, completion: 30, cache: 350 },
        };
      }),
    };

    await planTurnLLM(
      'hola, ¿cómo va todo?',
      mockProvider,
      { workspaceId: 'ws-1', workspaceName: 'kite', gitBranch: 'feat/a', mode: 'thread' },
      'turn-kv-1'
    );

    await planTurnLLM(
      'hola de nuevo',
      mockProvider,
      {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        gitBranch: 'feat/b',
        mode: 'code',
        activeTerminals: [{ sessionId: 't1', engine: 'grok', who: 'Orion', state: 'running' }],
      },
      'turn-kv-2'
    );

    expect(capturedCalls).toHaveLength(2);
    expect(capturedCalls[0].messages[0].role).toBe('system');
    expect(capturedCalls[0].messages[0].content).toBe(capturedCalls[1].messages[0].content);

    // Dynamic tail is separated from messages[0] and precedes the final user message
    const m0 = capturedCalls[0].messages;
    const m1 = capturedCalls[1].messages;
    expect(m0[m0.length - 1]).toEqual({ role: 'user', content: 'hola, ¿cómo va todo?' });
    expect(m1[m1.length - 2].content).toContain('Orion');
    expect(m1[m1.length - 2].content).not.toBe(m0[m0.length - 2].content);

    // Conversational turn pruned to <= 2 tools
    expect((capturedCalls[0].tools ?? []).length).toBeLessThanOrEqual(2);

    // Token breakdown recorded in runLedger with cacheHitRatio
    const run = runLedger.getRun('turn-kv-1');
    expect(run?.tokenBreakdown?.cachedTokens).toBe(350);
    expect(run?.tokenBreakdown?.cacheHitRatio).toBeCloseTo(0.7, 2);
  });

  it('bounds history to last 4 verbatim turns + compressed <=120-token rolling summary', async () => {
    let sentMessages: ProviderMessage[] = [];
    const mockProvider: PlannerProvider = {
      id: 'opencode',
      plan: vi.fn(async (messages) => {
        sentMessages = messages;
        return {
          rawText: JSON.stringify({ answer: 'Entendido.', reply: 'Entendido.', actions: [] }),
          latencyMs: 80,
          model: 'deepseek-v4.1-flash',
        };
      }),
    };

    const history: ProviderMessage[] = [];
    for (let i = 1; i <= 10; i++) {
      history.push({ role: 'user', content: `Pregunta número ${i} sobre el proyecto ${'detalle '.repeat(12)}` });
      history.push({ role: 'assistant', content: `Respuesta número ${i} con explicación ${'contexto '.repeat(12)}` });
    }

    await planTurnLLM(
      'seguimos con esto',
      mockProvider,
      { workspaceId: 'ws-1', workspaceName: 'kite', mode: 'thread' },
      'turn-hist-1',
      history
    );

    // System static + 1 summary + 8 verbatim messages (4 turns) + dynamic tail + user input = 12
    expect(sentMessages.length).toBeLessThanOrEqual(12);
    const verbatimContents = sentMessages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => m.content)
      .join('\n');
    expect(verbatimContents).toContain('Pregunta número 10');
    expect(verbatimContents).toContain('Pregunta número 7');
    expect(verbatimContents).not.toContain('Pregunta número 2');
    const summaryMsg = sentMessages.find((m) => m.content.includes('RESUMEN DE TURNOS PREVIOS'));
    expect(summaryMsg).toBeDefined();
    expect(summaryMsg!.content.length).toBeLessThanOrEqual(480);
  });

  it('retries once with full OPERATOR_NATIVE_TOOLS catalog when a pruned turn emits a missing tool', async () => {
    const toolLengths: number[] = [];
    const mockProvider: PlannerProvider = {
      id: 'opencode',
      plan: vi.fn(async (_messages, opts) => {
        toolLengths.push((opts?.tools ?? []).length);
        if (toolLengths.length === 1) {
          // Simulates model emitting a tool outside the pruned conversational subset or missing tool
          return {
            rawText: '',
            latencyMs: 60,
            model: 'deepseek-v4.1-flash',
            toolCalls: [{ name: 'open_terminals', arguments: { count: 1, engine: 'powershell' } }],
          };
        }
        return {
          rawText: 'Abriendo terminal.',
          latencyMs: 70,
          model: 'deepseek-v4.1-flash',
          toolCalls: [{ name: 'open_terminals', arguments: { count: 1, engine: 'powershell' } }],
        };
      }),
    };

    const plan = await planTurnLLM(
      'hola', // classified conversational first, then model unexpectedly tried open_terminals
      mockProvider,
      { workspaceId: 'ws-1', workspaceName: 'kite', mode: 'code' },
      'turn-retry-catalog'
    );

    expect(toolLengths).toHaveLength(2);
    expect(toolLengths[0]).toBeLessThanOrEqual(2);
    expect(toolLengths[1]).toBe(OPERATOR_NATIVE_TOOLS.length);
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0].type).toBe('open_terminals');
  });

  it('caches chat catalog with 30s TTL, invalidates on demand, and prewarms voice session', async () => {
    const first = await getCachedLiveChatCatalog('ws-1');
    const second = await getCachedLiveChatCatalog('ws-1');
    expect(first.entries).toHaveLength(1);
    expect(second.entries).toHaveLength(1);
    expect(ipc.listChatSummaries).toHaveBeenCalledTimes(1);

    invalidateChatCatalogCache('ws-1');
    await getCachedLiveChatCatalog('ws-1');
    expect(ipc.listChatSummaries).toHaveBeenCalledTimes(2);

    await expect(prewarmVoiceSession({ workspaceId: 'ws-1' })).resolves.toBeUndefined();
  });

  it('accepts confirm_proposal whose reply repeats the active draftProposal phrasing without prompt-echo retry', async () => {
    const proposal = {
      proposalId: 'prop-1795651197444-4m8i',
      status: 'awaiting_confirmation' as const,
      targetKind: 'subagent' as const,
      title: 'Corregir recorte superior del aura del asistente',
      taskBrief:
        'Localizar el componente de animación o figura del asistente en el proyecto kite, inspeccionar su contenedor, propiedades de overflow, máscaras o gradientes del aura/desvanecimiento en la parte superior y corregir el recorte.',
      questionForUser:
        '¿Quieres que lance un subagente para localizar el componente del asistente y revisar ese recorte en el desvanecimiento superior?',
      revision: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const planSpy = vi.fn(async () => ({
      rawText: JSON.stringify({
        reply:
          'Perfecto, ya lanzo el subagente para localizar el componente del asistente y revisar ese recorte en el desvanecimiento superior.',
        actions: [{ type: 'confirm_proposal', proposalId: proposal.proposalId }],
      }),
      latencyMs: 140,
      model: 'gemini-4-hydrogen-low',
    }));
    const mockProvider: PlannerProvider = { id: 'antigravity', plan: planSpy };

    const plan = await planTurnLLM(
      'sí, quiero que lo lances.',
      mockProvider,
      { workspaceId: 'ws-1', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      'turn-confirm-no-echo',
      undefined,
      { draftProposal: proposal }
    );

    expect(planSpy).toHaveBeenCalledTimes(1);
    expect(plan.strategy).toBe('llm');
    expect(plan.fallbackReason).toBeUndefined();
    expect(plan.actions).toEqual([
      { type: 'confirm_proposal', proposalId: proposal.proposalId },
    ]);
  });

  it('passes proposal scopeKey to heuristic fallback so natural confirmation recovers confirm_proposal if LLM errors', async () => {
    const proposalScope = 'thr-echo-fallback';
    voiceSessionStore.setDraftProposal(proposalScope, {
      proposalId: 'prop-1795651197444-4m8i',
      status: 'awaiting_confirmation',
      targetKind: 'subagent',
      title: 'Corregir recorte superior del aura del asistente',
      taskBrief: 'Revisar el recorte superior del aura.',
      questionForUser: '¿Quieres que lance el subagente?',
      revision: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const failingProvider: PlannerProvider = {
      id: 'antigravity',
      plan: vi.fn(async () => {
        throw new Error('transient gateway failure');
      }),
    };

    const fallbackPlan = await planTurnLLM(
      'sí, quiero que lo lances.',
      failingProvider,
      {
        workspaceId: 'ws-1',
        boundThreadId: proposalScope,
        mode: 'thread',
        voiceSessionActive: true,
      },
      'turn-fallback-scope'
    );

    expect(fallbackPlan.strategy).toBe('heuristic-fallback');
    expect(fallbackPlan.actions).toEqual([
      { type: 'confirm_proposal', proposalId: 'prop-1795651197444-4m8i' },
    ]);
  });

  it('S7/T8: disables nativeToolsEnabled for cli-* providers so cli-antigravity gets full JSON schema, omits tools, and logs configured model', async () => {
    let capturedMessages: ProviderMessage[] = [];
    let capturedTools: unknown[] | undefined = ['sentinel'];

    const cliMockProvider: PlannerProvider = {
      id: 'cli-antigravity',
      model: 'gemini-4-hydrogen-low',
      plan: vi.fn(async (messages, opts) => {
        capturedMessages = messages;
        capturedTools = opts?.tools;
        return {
          rawText: JSON.stringify({
            answer: 'Podemos rediseñar el Voice Mode para que se vea mucho más profesional.',
            reply: 'Podemos rediseñar el Voice Mode para que se vea mucho más profesional.',
            actions: [],
          }),
          latencyMs: 320,
          model: 'gemini-4-hydrogen-low',
        };
      }),
    };

    const plan = await planTurnLLM(
      'Creo que mejoremos bastante el voice mode',
      cliMockProvider,
      { workspaceId: 'ws-1', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      'turn-cli-schema-s7'
    );

    expect(plan.strategy).toBe('llm');
    expect(capturedMessages[0].content).toContain('ESQUEMA JSON PERMITIDO:');
    expect(capturedMessages[0].content).toContain('EJEMPLOS DE REFERENCIA:');
    expect(capturedMessages[0].content).not.toContain('MODO HERRAMIENTAS NATIVAS:');
    expect(capturedTools).toBeUndefined();

    const run = runLedger.getRun('turn-cli-schema-s7');
    const reqEvent = run?.events.find((e) => e.type === 'provider_request');
    expect((reqEvent?.payload as { model?: string } | undefined)?.model).toBe(
      'gemini-4-hydrogen-low'
    );
    // When nativeToolsEnabled is false, no native tools schema is sent so toolsSchemaTokens stays 0.
    expect(run?.tokenBreakdown?.toolsSchemaTokens).toBe(0);
  });

  it('S7/T8: cli-* providers skip native-tool full-catalog retry on empty output (only 1 correction retry, not 2 extra CLI calls)', async () => {
    const planSpy = vi.fn(async () => ({
      rawText: '',
      latencyMs: 50,
      model: 'gemini-4-hydrogen-low',
    }));
    const cliEmptyProvider: PlannerProvider = {
      id: 'cli-antigravity',
      model: 'gemini-4-hydrogen-low',
      plan: planSpy,
    };

    const plan = await planTurnLLM(
      'Creo que mejoremos bastante lo que sería el cómo se ve la parte del voice mode, ya que no me gusta para nada y lo siento poco profesional.',
      cliEmptyProvider,
      { workspaceId: 'ws-1', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      'turn-cli-empty-no-triple'
    );

    expect(plan.strategy).toBe('heuristic-fallback');
    // 1 primary attempt + 1 JSON correction retry (never 3 calls via native-tool full-catalog retry)
    expect(planSpy).toHaveBeenCalledTimes(2);
  });

  it('S7/T8: CliPlannerProvider uses 60s default timeout headroom and records Spanish timeout in RunLedger', async () => {
    const invokeSpy = vi.mocked(ipc.invokeCommand);
    invokeSpy.mockResolvedValueOnce({
      success: false,
      error: 'Tiempo de espera agotado (60s) ejecutando antigravity',
      latencyMs: 60012,
    });

    const cliProvider = new CliPlannerProvider({
      engine: 'antigravity',
      model: 'gemini-4-hydrogen-low',
    });

    const fallbackPlan = await planTurnLLM(
      'Creo que mejoremos bastante el voice mode',
      cliProvider,
      { workspaceId: 'ws-1', workspaceName: 'kite', mode: 'thread', voiceSessionActive: true },
      'turn-cli-timeout-s7'
    );

    expect(invokeSpy).toHaveBeenCalledWith(
      'query_operator_agent',
      expect.objectContaining({
        engine: 'antigravity',
        model: 'gemini-4-hydrogen-low',
        timeoutSecs: 60,
      })
    );
    expect(fallbackPlan.strategy).toBe('heuristic-fallback');
    expect(fallbackPlan.fallbackReason).toContain('Tiempo de espera agotado');

    const run = runLedger.getRun('turn-cli-timeout-s7');
    const timeoutEv = run?.events.find((e) => e.type === 'run_timeout');
    expect(timeoutEv).toBeDefined();
    expect(run?.outcome).toBe('timeout');
    const reqEv = run?.events.find((e) => e.type === 'provider_request');
    expect((reqEv?.payload as { model?: string } | undefined)?.model).toBe(
      'gemini-4-hydrogen-low'
    );
  });

  it('S7/T8: ensureVoiceSessionPrewarmHook fires prewarm_operator_agent immediately on voice start without waiting on chat catalog', async () => {
    saveOperatorConfig({
      activeProvider: 'antigravity',
      antigravityModel: '   ',
    });
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);

    // Hold listChatSummaries pending to verify prewarm_operator_agent is dispatched in parallel, not blocked behind it.
    let resolveCatalog!: (val: unknown[]) => void;
    vi.mocked(ipc.listChatSummaries).mockImplementationOnce(
      () => new Promise<any>((res) => { resolveCatalog = res; })
    );

    try {
      ensureVoiceSessionPrewarmHook();
      voiceSessionStore.startSession('thread-prewarm-s7', 'thread');

      // Allow microtask queue to flush without resolving the catalog promise
      await Promise.resolve();
      await Promise.resolve();

      expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith('prewarm_operator_agent', {
        engine: 'antigravity',
        model: 'gemini-4-hydrogen-low',
      });
    } finally {
      resolveCatalog?.([]);
      voiceSessionStore.stopSession();
      vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
    }
  });
});
