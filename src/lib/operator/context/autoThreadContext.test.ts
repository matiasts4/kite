import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../ipc';
import { runOperatorTurn } from '../index';
import type { PlannerProvider, ProviderMessage } from '../providers/types';
import { resetThreadContextHydratorCacheForTests } from './threadContextHydrator';
import { resetWorkspaceSnapshotCacheForTests } from './workspaceSnapshot';
import { resetStageSnapshotForTests } from './stageSnapshot';
import { ctxClient } from './ctxClient';

vi.mock('../../ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ipc')>();
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn(async (cmd: string) => {
      if (cmd === 'dispatch_send') return { status: 'submitted' };
      if (cmd === 'create_general_chat') return { id: 'thr-new-created' };
      return {};
    }),
    invokeFlatCommand: vi.fn(async () => ({ ok: true })),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
    loadChatThread: vi.fn(async () => null),
    inspectChatThreadCompact: vi.fn(async () => ({ ok: false })),
    getAgentVoiceContext: vi.fn(async () => null),
  };
});

describe('S1 & S3 — Argos Automatic Pre-Response & Pre-Injection Existing-Thread Inspection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ctxClient.resetForTests();
    resetThreadContextHydratorCacheForTests();
    resetWorkspaceSnapshotCacheForTests();
    resetStageSnapshotForTests();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'dispatch_send') return { status: 'submitted' };
      if (cmd === 'create_general_chat') return { id: 'thr-new-created' };
      return {};
    });
  });

  it('S1: auto-hydrates a referenced existing thread before calling provider.plan so prior recommendations are present on turn 1', async () => {
    vi.mocked(ipc.inspectChatThreadCompact).mockResolvedValue({
      ok: true,
      threadId: 'thr-auth-1',
      title: 'Auth Refactor',
      status: 'idle',
      provider: 'claude',
      workspaceId: 'ws-kite',
      needsYou: false,
      lastAssistantItemId: 'a-7',
      recentTurns: [
        { id: 'u-6', role: 'user', text: '¿Qué recomiendas para sesiones?' },
        {
          id: 'a-7',
          role: 'assistant',
          text: 'Recomendaciones: 1) Rotar refresh tokens. 2) Agregar tests de revocación.',
        },
      ],
    });

    let capturedMessages: ProviderMessage[] = [];
    const provider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4-fast',
      plan: vi.fn(async (messages) => {
        capturedMessages = messages;
        return {
          rawText: JSON.stringify({
            answer: 'En Auth Refactor recomendó rotar refresh tokens y agregar tests de revocación.',
            reply: 'En Auth Refactor recomendó rotar refresh tokens y agregar tests de revocación.',
            actions: [],
          }),
          latencyMs: 12,
          model: 'grok-4-fast',
        };
      }),
    };

    const res = await runOperatorTurn('¿Qué recomendó el hilo de Auth Refactor?', {
      provider,
      context: {
        workspaceId: 'ws-kite',
        workspaceName: 'kite',
        mode: 'thread',
        activeThreads: [
          {
            id: 'thr-auth-1',
            title: 'Auth Refactor',
            provider: 'claude',
            status: 'idle',
            updatedAtUnixMs: Date.now(),
          },
        ],
      },
    });

    expect(res.overallSuccess).toBe(true);
    expect(ipc.inspectChatThreadCompact).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 'thr-auth-1' })
    );
    const dynamicContextMsg = capturedMessages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    expect(dynamicContextMsg).toContain('## Contexto del Hilo Existente Inspeccionado');
    expect(dynamicContextMsg).toContain('1) Rotar refresh tokens.');
    expect(dynamicContextMsg).toContain('2) Agregar tests de revocación.');
  });

  it('S3: defers heuristic existing-thread injection ("en el hilo ...") to LLM instead of blindly dispatching', async () => {
    vi.mocked(ipc.inspectChatThreadCompact).mockResolvedValue({
      ok: true,
      threadId: 'thr-auth-1',
      title: 'Auth Refactor',
      status: 'idle',
      provider: 'claude',
      workspaceId: 'ws-kite',
      needsYou: false,
      lastAssistantItemId: 'a-10',
      recentTurns: [
        { id: 'u-9', role: 'user', text: 'Opciones?' },
        { id: 'a-10', role: 'assistant', text: 'Opción 1: JWT. Opción 2: Cookies HttpOnly.' },
      ],
    });

    const planMock = vi.fn(async () => ({
      rawText: JSON.stringify({
        reply: 'Enviando la opción 2 de cookies HttpOnly al hilo.',
        actions: [
          {
            type: 'launch_thread',
            threadId: 'thr-auth-1',
            body: 'Implementa la Opción 2 (Cookies HttpOnly) que recomendaste en el turno anterior.',
          },
        ],
      }),
      latencyMs: 10,
      model: 'grok-4-fast',
    }));

    const provider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4-fast',
      plan: planMock,
    };

    const res = await runOperatorTurn('en el hilo thr-auth-1 aplica la opción 2', {
      provider,
      context: {
        workspaceId: 'ws-kite',
        mode: 'code',
        activeThreads: [
          {
            id: 'thr-auth-1',
            title: 'Auth Refactor',
            provider: 'claude',
            status: 'idle',
            updatedAtUnixMs: Date.now(),
          },
        ],
      },
    });

    expect(res.overallSuccess).toBe(true);
    expect(planMock).toHaveBeenCalled();
    expect(ipc.inspectChatThreadCompact).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 'thr-auth-1' })
    );
  });

  it('S3: automatically runs inspect_thread and re-plans ONCE before executing launch_thread on an uninspected existing thread', async () => {
    vi.mocked(ipc.inspectChatThreadCompact).mockResolvedValue({
      ok: true,
      threadId: 'thr-pay-7',
      title: 'Pagos Stripe',
      status: 'idle',
      provider: 'codex',
      workspaceId: 'ws-kite',
      needsYou: false,
      lastAssistantItemId: 'a-20',
      recentTurns: [
        { id: 'u-19', role: 'user', text: 'Revisa los webhooks' },
        {
          id: 'a-20',
          role: 'assistant',
          text: 'Recomendación crítica: agregar clave de idempotencia en webhooks antes de migrar.',
        },
      ],
    });

    const callHistory: ProviderMessage[][] = [];
    const planMock = vi.fn(async (messages: ProviderMessage[]) => {
      callHistory.push(messages);
      if (callHistory.length === 1) {
        // First pass: LLM tries to inject directly without inspecting thr-pay-7
        return {
          rawText: JSON.stringify({
            reply: 'Le digo al hilo que avance.',
            actions: [
              {
                type: 'launch_thread',
                threadId: 'thr-pay-7',
                body: 'Avanza con la migración.',
              },
            ],
          }),
          latencyMs: 10,
          model: 'grok-4-fast',
        };
      }
      // Second pass: after automatic pre-injection inspection, LLM incorporates prior recommendation
      return {
        rawText: JSON.stringify({
          reply: 'Le indiqué al hilo que aplique la clave de idempotencia en webhooks antes de migrar.',
          actions: [
            {
              type: 'launch_thread',
              threadId: 'thr-pay-7',
              body: 'Aplica primero la recomendación de clave de idempotencia en webhooks antes de migrar.',
            },
          ],
        }),
        latencyMs: 10,
        model: 'grok-4-fast',
      };
    });

    const provider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4-fast',
      plan: planMock,
    };

    const res = await runOperatorTurn('Dile que avance con eso', {
      provider,
      context: {
        workspaceId: 'ws-kite',
        mode: 'thread',
        activeThreads: [
          {
            id: 'thr-pay-7',
            title: 'Pagos Stripe',
            provider: 'codex',
            status: 'idle',
            updatedAtUnixMs: Date.now(),
          },
        ],
      },
    });

    expect(res.overallSuccess).toBe(true);
    expect(planMock).toHaveBeenCalledTimes(2);
    expect(ipc.inspectChatThreadCompact).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 'thr-pay-7' })
    );
    const secondCallJoined = callHistory[1].map((m) => m.content).join('\n');
    expect(secondCallJoined).toContain('clave de idempotencia en webhooks');

    const dispatchCalls = vi
      .mocked(ipc.invokeCommand)
      .mock.calls.filter(([cmd]) => cmd === 'dispatch_send');
    expect(dispatchCalls).toHaveLength(1);
    expect(dispatchCalls[0][1]).toEqual(
      expect.objectContaining({
        address: 'thread:thr-pay-7',
        body: expect.stringContaining('clave de idempotencia en webhooks'),
      })
    );
  });

  it('S3: skips redundant pre-injection re-plan when target thread is already in context.inspectedThreads or when creating a new thread', async () => {
    const planMock = vi.fn(async () => ({
      rawText: JSON.stringify({
        reply: 'Listo, enviando seguimiento.',
        actions: [
          {
            type: 'launch_thread',
            threadId: 'thr-already-1',
            body: 'Aplica la recomendación 1.',
          },
        ],
      }),
      latencyMs: 8,
      model: 'grok-4-fast',
    }));

    const provider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4-fast',
      plan: planMock,
    };

    const res = await runOperatorTurn('Aplica la recomendación 1', {
      provider,
      context: {
        workspaceId: 'ws-kite',
        mode: 'thread',
        inspectedThreads: {
          'thr-already-1': {
            threadId: 'thr-already-1',
            title: 'Already Inspected',
            status: 'idle',
            needsYou: false,
            recentTurns: [
              { role: 'assistant', text: 'Recomendación 1: usar debounce de 300ms.' },
            ],
            source: 'stage',
            inspectedAt: Date.now(),
          },
        },
      },
    });

    expect(res.overallSuccess).toBe(true);
    expect(planMock).toHaveBeenCalledTimes(1);
    expect(ipc.inspectChatThreadCompact).not.toHaveBeenCalled();

    // New thread launch (no threadId) also executes in 1 pass without inspecting
    const newThreadProvider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4-fast',
      plan: vi.fn(async () => ({
        rawText: JSON.stringify({
          reply: 'Abriendo hilo nuevo.',
          actions: [{ type: 'launch_thread', title: 'Nuevo', body: 'Investigar logs' }],
        }),
        latencyMs: 8,
        model: 'grok-4-fast',
      })),
    };

    const newRes = await runOperatorTurn('Abre un hilo nuevo para investigar logs', {
      provider: newThreadProvider,
      context: { workspaceId: 'ws-kite', mode: 'thread' },
    });
    expect(newRes.overallSuccess).toBe(true);
    expect(newThreadProvider.plan).toHaveBeenCalledTimes(1);
    expect(ipc.inspectChatThreadCompact).not.toHaveBeenCalled();
  });
});
