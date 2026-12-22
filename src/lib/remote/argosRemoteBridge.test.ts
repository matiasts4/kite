import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockListen } = vi.hoisted(() => ({
  mockListen: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: mockListen,
}));

import {
  REMOTE_APPEARANCE_CHANGED_EVENT,
  REMOTE_ARGOS_TURN_REQUEST_EVENT,
  REMOTE_LOCALE_CHANGED_EVENT,
  REMOTE_PROACTIVE_RESOLVE_REQUEST_EVENT,
  handleArgosRemoteTurnRequest,
  handleRemoteAppearanceChangedEvent,
  handleRemoteLocaleChangedEvent,
  handleRemoteProactiveResolveRequest,
  initArgosRemoteBridge,
} from './argosRemoteBridge';
import { getAppLocale, setAppLocale } from '../i18n/core';
import type { OperatorTurnResult } from '../operator/index';
import type { DraftTaskProposal, VoiceSessionState } from '../operator/voice/voiceSessionStore';

function makeBaseSnapshot(overrides: Partial<VoiceSessionState> = {}): VoiceSessionState {
  return {
    phase: 'inactive',
    boundThreadId: null,
    activeSurface: 'orb',
    micMuted: false,
    speakerMuted: false,
    isPausedForDictation: false,
    liveAudioLevel: 0,
    ...overrides,
  };
}

describe('argosRemoteBridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {};
  });

  it('executes runOperatorTurn with source voz + ttsEnabled false and replies with receipts and active proposal', async () => {
    const proposal: DraftTaskProposal = {
      proposalId: 'prop-1',
      status: 'awaiting_confirmation',
      targetKind: 'subagent',
      title: 'Revisar pruebas de auth',
      taskBrief: 'Ejecutar suite de auth y reportar hallazgos.',
      revision: 1,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const turnResult: OperatorTurnResult = {
      turnId: 'turn-123',
      plan: {
        strategy: 'llm',
        actions: [],
        reply: 'Propuesta lista para confirmar.',
      },
      receipts: [
        {
          actionIdx: 0,
          type: 'propose_task',
          ok: true,
          summaryEs: 'Propuesta preparada: Revisar pruebas de auth',
          data: { proposalId: 'prop-1' },
        },
      ],
      reply: 'Propuesta lista para confirmar.',
      overallSuccess: true,
      durationMs: 320,
      strategy: 'llm',
      providerId: 'grok',
    };

    const runTurn = vi.fn().mockResolvedValue(turnResult);
    const sendReply = vi.fn().mockResolvedValue(undefined);
    const history = [{ role: 'user' as const, content: 'Hola Argos' }];

    const result = await handleArgosRemoteTurnRequest(
      {
        requestId: 'req-42',
        transcript: '  Prepara un subagente para revisar auth  ',
        workspaceId: 'ws-kite',
        history,
      },
      {
        runOperatorTurn: runTurn,
        getSnapshot: () => ({ ...makeBaseSnapshot(), activeProposal: proposal }),
        getDraftProposal: () => null,
        replyRemoteArgosTurn: sendReply,
      }
    );

    expect(runTurn).toHaveBeenCalledWith('Prepara un subagente para revisar auth', {
      source: 'voz',
      ttsEnabled: false,
      workspaceId: 'ws-kite',
      history,
      turnId: undefined,
      mode: undefined,
    });

    expect(sendReply).toHaveBeenCalledWith('req-42', {
      ok: true,
      turnId: 'turn-123',
      transcript: 'Prepara un subagente para revisar auth',
      reply: 'Propuesta lista para confirmar.',
      receipts: turnResult.receipts,
      proposal,
      strategy: 'llm',
      durationMs: 320,
      overallSuccess: true,
      providerId: 'grok',
      model: undefined,
      argosMs: expect.any(Number),
      totalMs: expect.any(Number),
    });
    expect(result?.ok).toBe(true);
    expect(result?.argosMs).toEqual(expect.any(Number));
    expect(result?.totalMs).toEqual(expect.any(Number));
  });

  it('falls back to voiceSessionStore draftProposal when activeProposal is not set', async () => {
    const draft: DraftTaskProposal = {
      proposalId: 'prop-draft-2',
      status: 'awaiting_confirmation',
      targetKind: 'thread',
      title: 'Hilo de refactor',
      taskBrief: 'Refactorizar módulo remoto.',
      revision: 2,
      createdAt: 1000,
      updatedAt: 2000,
    };

    const sendReply = vi.fn().mockResolvedValue(undefined);
    const runTurn = vi.fn().mockResolvedValue({
      turnId: 'turn-200',
      plan: { strategy: 'heuristic', actions: [] },
      receipts: [],
      reply: 'Listo.',
      overallSuccess: true,
      durationMs: 95,
      strategy: 'heuristic',
    } satisfies OperatorTurnResult);

    await handleArgosRemoteTurnRequest(
      { requestId: 'req-draft', transcript: 'Crea un hilo' },
      {
        runOperatorTurn: runTurn,
        getSnapshot: () => makeBaseSnapshot({ draftProposal: draft }),
        getDraftProposal: () => null,
        replyRemoteArgosTurn: sendReply,
      }
    );

    expect(sendReply).toHaveBeenCalledWith(
      'req-draft',
      expect.objectContaining({ ok: true, proposal: draft })
    );
  });

  it('always replies with ok false when runOperatorTurn throws so mobile never times out', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runTurn = vi.fn().mockRejectedValue(new Error('Proveedor sin cuota disponible'));
    const sendReply = vi.fn().mockResolvedValue(undefined);

    const outcome = await handleArgosRemoteTurnRequest(
      {
        requestId: 'req-err-1',
        turnId: 'turn-err',
        transcript: 'Abre un agente',
      },
      {
        runOperatorTurn: runTurn,
        replyRemoteArgosTurn: sendReply,
      }
    );

    expect(sendReply).toHaveBeenCalledWith('req-err-1', {
      ok: false,
      error: 'Proveedor sin cuota disponible',
      errorCode: 'argos_transient_error',
      retryable: true,
      turnId: 'turn-err',
      transcript: 'Abre un agente',
      receipts: [],
      proposal: null,
      argosMs: expect.any(Number),
      totalMs: expect.any(Number),
    });
    expect(outcome).toEqual(
      expect.objectContaining({
        ok: false,
        error: 'Proveedor sin cuota disponible',
        errorCode: 'argos_transient_error',
        retryable: true,
      })
    );
    warnSpy.mockRestore();
  });

  it('replies with ok false and non-retryable empty_transcript when transcript is empty', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runTurn = vi.fn();
    const sendReply = vi.fn().mockResolvedValue(undefined);

    const outcome = await handleArgosRemoteTurnRequest(
      { requestId: 'req-empty', transcript: '   ' },
      { runOperatorTurn: runTurn, replyRemoteArgosTurn: sendReply }
    );

    expect(runTurn).not.toHaveBeenCalled();
    expect(sendReply).toHaveBeenCalledWith(
      'req-empty',
      expect.objectContaining({
        ok: false,
        errorCode: 'empty_transcript',
        retryable: false,
        error: expect.stringMatching(/transcripción/i),
        totalMs: expect.any(Number),
      })
    );
    expect(outcome?.argosMs).toBeUndefined();
    warnSpy.mockRestore();
  });

  it('records deterministic stage latency telemetry (sttMs, argosMs, totalMs) and fallbackUsed', async () => {
    let clock = 1000;
    const now = () => clock;

    const runTurn = vi.fn().mockImplementation(async () => {
      clock += 275;
      return {
        turnId: 'turn-lat-1',
        plan: { strategy: 'heuristic', actions: [] },
        receipts: [],
        reply: 'Fallback aplicado.',
        overallSuccess: true,
        durationMs: 275,
        strategy: 'heuristic',
        fallbackReason: 'LLM unavailable',
      } satisfies OperatorTurnResult;
    });
    const sendReply = vi.fn().mockImplementation(async () => {
      clock += 5;
    });

    const outcome = await handleArgosRemoteTurnRequest(
      {
        requestId: 'req-lat-1',
        transcript: 'Estado',
        sttMs: 142.4,
      },
      {
        runOperatorTurn: runTurn,
        getSnapshot: () => makeBaseSnapshot(),
        getDraftProposal: () => null,
        replyRemoteArgosTurn: sendReply,
        now,
      }
    );

    expect(outcome).toEqual(
      expect.objectContaining({
        ok: true,
        sttMs: 142,
        argosMs: 275,
        totalMs: 275,
        fallbackUsed: true,
      })
    );
  });

  it('times out hung operator turns with retryable argos_timeout error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const runTurn = vi.fn().mockImplementation(() => new Promise<OperatorTurnResult>(() => {}));
      const sendReply = vi.fn().mockResolvedValue(undefined);

      const pending = handleArgosRemoteTurnRequest(
        {
          requestId: 'req-timeout-1',
          turnId: 'turn-timeout-1',
          transcript: 'Ejecuta algo lento',
          timeoutMs: 250,
        },
        {
          runOperatorTurn: runTurn,
          replyRemoteArgosTurn: sendReply,
        }
      );

      await vi.advanceTimersByTimeAsync(260);
      const outcome = await pending;

      expect(outcome).toEqual(
        expect.objectContaining({
          ok: false,
          errorCode: 'argos_timeout',
          retryable: true,
          argosMs: expect.any(Number),
          totalMs: expect.any(Number),
        })
      );
      expect(sendReply).toHaveBeenCalledWith(
        'req-timeout-1',
        expect.objectContaining({
          ok: false,
          errorCode: 'argos_timeout',
          retryable: true,
        })
      );
    } finally {
      vi.useRealTimers();
      warnSpy.mockRestore();
    }
  });

  it('deduplicates concurrent in-flight requestIds across reconnect/replay in initArgosRemoteBridge', async () => {
    let listenerCb: ((event: { payload: any }) => void) | null = null;
    const unlistenSpy = vi.fn();
    mockListen.mockImplementation(async (eventName: string, cb: (event: { payload: any }) => void) => {
      if (eventName === REMOTE_ARGOS_TURN_REQUEST_EVENT) {
        listenerCb = cb;
      }
      return unlistenSpy;
    });

    let resolveTurn!: (val: OperatorTurnResult) => void;
    const runTurn = vi.fn().mockImplementation(
      () =>
        new Promise<OperatorTurnResult>((resolve) => {
          resolveTurn = resolve;
        })
    );
    const sendReply = vi.fn().mockResolvedValue(undefined);

    const cleanup = initArgosRemoteBridge({
      runOperatorTurn: runTurn,
      getSnapshot: () => makeBaseSnapshot(),
      getDraftProposal: () => null,
      replyRemoteArgosTurn: sendReply,
    });

    await vi.waitFor(() => {
      expect(listenerCb).not.toBeNull();
    });

    listenerCb!({ payload: { requestId: 'req-dup', transcript: 'Primera vez' } });
    listenerCb!({ payload: { requestId: 'req-dup', transcript: 'Reenvío duplicado' } });

    await vi.waitFor(() => {
      expect(runTurn).toHaveBeenCalledTimes(1);
    });

    resolveTurn({
      turnId: 'turn-dup',
      plan: { strategy: 'heuristic', actions: [] },
      receipts: [],
      reply: 'Listo.',
      overallSuccess: true,
      durationMs: 12,
      strategy: 'heuristic',
    });

    await vi.waitFor(() => {
      expect(sendReply).toHaveBeenCalledTimes(1);
    });

    cleanup();
    expect(unlistenSpy).toHaveBeenCalledTimes(4);
  });

  it('subscribes to remote:argos-turn-request via Tauri listen and cleans up cleanly', async () => {
    let listenerCb: ((event: { payload: any }) => void) | null = null;
    const unlistenSpy = vi.fn();
    mockListen.mockImplementation(async (eventName: string, cb: (event: { payload: any }) => void) => {
      if (eventName === REMOTE_ARGOS_TURN_REQUEST_EVENT) {
        listenerCb = cb;
      }
      return unlistenSpy;
    });

    const runTurn = vi.fn().mockResolvedValue({
      turnId: 'turn-bridge',
      plan: { strategy: 'heuristic', actions: [] },
      receipts: [],
      reply: 'Todo en orden.',
      overallSuccess: true,
      durationMs: 42,
      strategy: 'heuristic',
    } satisfies OperatorTurnResult);
    const sendReply = vi.fn().mockResolvedValue(undefined);

    const cleanup = initArgosRemoteBridge({
      runOperatorTurn: runTurn,
      getSnapshot: () => makeBaseSnapshot(),
      getDraftProposal: () => null,
      replyRemoteArgosTurn: sendReply,
    });

    expect(mockListen).toHaveBeenCalledWith(REMOTE_ARGOS_TURN_REQUEST_EVENT, expect.any(Function));
    await vi.waitFor(() => {
      expect(listenerCb).not.toBeNull();
    });

    listenerCb!({ payload: { requestId: 'req-live', transcript: 'Estado del proyecto' } });
    await vi.waitFor(() => {
      expect(sendReply).toHaveBeenCalledWith(
        'req-live',
        expect.objectContaining({ ok: true, reply: 'Todo en orden.' })
      );
    });

    cleanup();
    expect(unlistenSpy).toHaveBeenCalledTimes(4);
  });

  it('handles remote:locale-changed without echoing and bridges proactive voice reports once', async () => {
    setAppLocale('en');
    handleRemoteLocaleChangedEvent({ locale: 'es' });
    expect(getAppLocale()).toBe('es');
    handleRemoteLocaleChangedEvent({ locale: 'fr' as unknown as 'es' });
    expect(getAppLocale()).toBe('es');

    const listeners = new Map<string, (event: { payload: any }) => void>();
    const storeListeners = new Set<() => void>();
    const unlistenSpy = vi.fn();
    mockListen.mockImplementation(async (eventName: string, cb: (event: { payload: any }) => void) => {
      listeners.set(eventName, cb);
      return unlistenSpy;
    });

    const publishProactive = vi.fn().mockResolvedValue(true);
    const executeResolve = vi.fn().mockResolvedValue({
      actionIdx: 0,
      type: 'resolve_proactive_item',
      ok: true,
      summaryEs: 'Sugerencia aceptada.',
    });
    const sendResolveReply = vi.fn().mockResolvedValue(true);

    const cleanup = initArgosRemoteBridge({
      getSnapshot: () => makeBaseSnapshot({ boundThreadId: 'thread-proactive' }),
      getThreadVoiceTurns: () => [
        {
          turnId: 'turn-pro-1',
          userPrompt: '',
          source: 'voz',
          isProactiveReport: true,
          reply: 'Subagente completado.',
          receipts: [],
          createdAt: 1000,
          completedAt: 1200,
        },
      ],
      subscribeVoiceStore: (fn) => {
        storeListeners.add(fn);
        return () => storeListeners.delete(fn);
      },
      publishRemoteProactiveEvent: publishProactive,
      executeResolveProactiveAction: executeResolve,
      replyRemoteProactiveResolve: sendResolveReply,
    });

    for (const fn of storeListeners) fn();
    for (const fn of storeListeners) fn();

    await vi.waitFor(() => {
      expect(publishProactive).toHaveBeenCalledTimes(1);
    });
    expect(publishProactive).toHaveBeenCalledWith(
      expect.objectContaining({
        turnId: 'turn-pro-1',
        threadId: 'thread-proactive',
        reply: 'Subagente completado.',
      })
    );

    await vi.waitFor(() => {
      expect(listeners.has(REMOTE_LOCALE_CHANGED_EVENT)).toBe(true);
      expect(listeners.has(REMOTE_APPEARANCE_CHANGED_EVENT)).toBe(true);
      expect(listeners.has(REMOTE_PROACTIVE_RESOLVE_REQUEST_EVENT)).toBe(true);
    });

    listeners.get(REMOTE_LOCALE_CHANGED_EVENT)!({ payload: { locale: 'en' } });
    expect(getAppLocale()).toBe('en');

    const themeEvents: CustomEvent[] = [];
    const onTheme = (ev: Event) => themeEvents.push(ev as CustomEvent);
    window.addEventListener('kite:theme-changed', onTheme);
    handleRemoteAppearanceChangedEvent({
      appearanceMode: 'light',
      lightThemeId: 'kite-light',
      wallpaperId: 'aurora-mesh',
      translucentGlass: true,
      pixelPreset: 'prowl',
      pixelFxBudget: 'eco',
    });
    window.removeEventListener('kite:theme-changed', onTheme);
    expect(themeEvents.length).toBe(1);
    expect(themeEvents[0].detail.source).toBe('remote');
    expect(themeEvents[0].detail.appearanceMode).toBe('light');

    listeners.get(REMOTE_PROACTIVE_RESOLVE_REQUEST_EVENT)!({
      payload: {
        requestId: 'req-pro-1',
        action: { type: 'resolve_proactive_item', operation: 'accept_suggestion', suggestionId: 'sug-1' },
      },
    });
    await vi.waitFor(() => {
      expect(sendResolveReply).toHaveBeenCalledWith(
        'req-pro-1',
        expect.objectContaining({ ok: true })
      );
    });

    const forbiddenRes = await handleRemoteProactiveResolveRequest(
      {
        requestId: 'req-forbidden',
        action: {
          type: 'resolve_proactive_item',
          operation: 'accept_campaign_slice' as any,
          targetQuery: 'slice-1',
        },
      },
      { replyRemoteProactiveResolve: sendResolveReply }
    );
    expect(forbiddenRes?.ok).toBe(false);
    expect(forbiddenRes?.errorCode).toBe('forbidden_operation');

    cleanup();
    expect(unlistenSpy).toHaveBeenCalledTimes(4);
  });

  it('forwards optional watch agentId and threadId into operator turn context', async () => {
    const runTurn = vi.fn().mockResolvedValue({
      turnId: 'turn-watch-1',
      plan: { strategy: 'llm', actions: [], reply: 'Enviado a Hunter.' },
      receipts: [],
      reply: 'Enviado a Hunter.',
      overallSuccess: true,
      durationMs: 120,
      strategy: 'llm',
    });
    const sendReply = vi.fn().mockResolvedValue(undefined);

    await handleArgosRemoteTurnRequest(
      {
        requestId: 'req-watch-1',
        transcript: 'Corre los tests del modulo watch',
        workspaceId: 'ws-kite',
        agentId: 'agent-hunter',
        threadId: 'thread-42',
      },
      {
        runOperatorTurn: runTurn,
        getSnapshot: () => makeBaseSnapshot(),
        getDraftProposal: () => null,
        replyRemoteArgosTurn: sendReply,
      }
    );

    expect(runTurn).toHaveBeenCalledWith('Corre los tests del modulo watch', {
      source: 'voz',
      ttsEnabled: false,
      workspaceId: 'ws-kite',
      history: undefined,
      turnId: undefined,
      mode: undefined,
      context: {
        boundThreadId: 'thread-42',
        boundAgentId: 'agent-hunter',
      },
    });
  });
});
