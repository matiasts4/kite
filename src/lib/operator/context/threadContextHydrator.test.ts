import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../ipc';
import {
  inspectThreadRecentContext,
  resetThreadContextHydratorCacheForTests,
  resolveActiveScreenThreadId,
  resolveReferencedExistingThread,
} from './threadContextHydrator';
import {
  buildEnrichedTurnContext,
  resetWorkspaceSnapshotCacheForTests,
} from './workspaceSnapshot';
import {
  publishStageSnapshot,
  resetStageSnapshotForTests,
} from './stageSnapshot';
import { ARGOS_DIRECTOR_SESSION_KEY, voiceSessionStore } from '../voice/voiceSessionStore';

vi.mock('../../ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ipc')>();
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn(async () => null),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
    loadChatThread: vi.fn(async () => null),
    inspectChatThreadCompact: vi.fn(async () => ({ ok: false })),
    getAgentVoiceContext: vi.fn(async () => null),
  };
});

describe('S1 — threadContextHydrator: compact recent-turn inspection & pre-response auto-hydration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetThreadContextHydratorCacheForTests();
    resetWorkspaceSnapshotCacheForTests();
    resetStageSnapshotForTests();
    voiceSessionStore.stopSession();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
  });

  it('resolveActiveScreenThreadId prefers real bound thread, falls back to focused/selected stage thread, and skips ephemeral IDs', () => {
    expect(
      resolveActiveScreenThreadId('thr-bound-1', {
        focusedThreadId: 'thr-stage-2',
        selectedThreadId: 'thr-stage-3',
      })
    ).toEqual({ threadId: 'thr-bound-1', source: 'bound' });

    expect(
      resolveActiveScreenThreadId(ARGOS_DIRECTOR_SESSION_KEY, {
        focusedThreadId: 'thr-stage-2',
        selectedThreadId: 'thr-stage-3',
      })
    ).toEqual({ threadId: 'thr-stage-2', source: 'stage' });

    expect(
      resolveActiveScreenThreadId('voice-temp-123', {
        focusedThreadId: null,
        selectedThreadId: 'thr-stage-3',
      })
    ).toEqual({ threadId: 'thr-stage-3', source: 'stage' });

    expect(
      resolveActiveScreenThreadId('new', {
        focusedThreadId: null,
        selectedThreadId: null,
      })
    ).toBeNull();
  });

  it('inspectThreadRecentContext prefers inspectChatThreadCompact with wider maxTurnChars, preserves recommendations & pending state, and caches within TTL', async () => {
    const recText =
      'Recomendaciones:\n1. Hidratar turnos previos.\n2. Proteger inyección con pre-inspección.\n3. Mantener presupuesto compacto en Realtime.';
    vi.mocked(ipc.inspectChatThreadCompact).mockResolvedValue({
      ok: true,
      threadId: 'thr-auth-1',
      title: 'Auth Refactor',
      status: 'pendingApproval',
      provider: 'claude',
      model: 'claude-sonnet-4',
      workspaceId: 'ws-kite',
      needsYou: true,
      pendingApproval: { title: 'Run cargo test' },
      failedTools: [{ name: 'vitest', summary: 'failed', error: '2 specs failed' }],
      activeTools: [],
      subagentRuns: [{ id: 'sub-1', role: 'Explorer', status: 'completed', summary: 'Mapped auth flow' }],
      lastAssistantItemId: 'a-42',
      recentTurns: [
        { id: 'u-41', role: 'user', text: 'Analiza auth y dame recomendaciones.' },
        { id: 'a-42', role: 'assistant', text: recText },
      ],
    });

    const snap = await inspectThreadRecentContext('thr-auth-1', { source: 'stage' });
    expect(snap).not.toBeNull();
    expect(ipc.inspectChatThreadCompact).toHaveBeenCalledTimes(1);
    expect(ipc.inspectChatThreadCompact).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thr-auth-1',
        maxTurns: 6,
        maxTurnChars: 1200,
        includeTools: true,
        includeSubagents: true,
      })
    );
    expect(snap?.title).toBe('Auth Refactor');
    expect(snap?.needsYou).toBe(true);
    expect(snap?.pendingApprovalSummary).toContain('Run cargo test');
    expect(snap?.lastAssistantItemId).toBe('a-42');
    expect(snap?.recentTurns).toHaveLength(2);
    expect(snap?.recentTurns[1].text).toContain('3. Mantener presupuesto compacto en Realtime.');

    // Cached hit avoids duplicate IPC within TTL
    const snap2 = await inspectThreadRecentContext('thr-auth-1', { source: 'stage' });
    expect(snap2?.threadId).toBe('thr-auth-1');
    expect(ipc.inspectChatThreadCompact).toHaveBeenCalledTimes(1);

    // Invalidated on kite:threads-changed
    window.dispatchEvent(new CustomEvent('kite:threads-changed'));
    await inspectThreadRecentContext('thr-auth-1', { source: 'stage' });
    expect(ipc.inspectChatThreadCompact).toHaveBeenCalledTimes(2);
  });

  it('falls back to loadChatThread when compact IPC is unavailable', async () => {
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
    vi.mocked(ipc.loadChatThread).mockResolvedValue({
      id: 'thr-fallback',
      title: 'Fallback Thread',
      status: 'idle',
      provider: 'codex',
      items: [
        { id: 'u-1', kind: 'user', text: 'Revisa el bug de cache' },
        { id: 'a-1', kind: 'assistant', text: 'Recomiendo limpiar la cache al cambiar de rama.' },
        { id: 'u-int', kind: 'user', text: 'Hidden wakeup', internalDispatch: true },
      ],
    } as any);

    const snap = await inspectThreadRecentContext('thr-fallback', { source: 'referenced' });
    expect(snap).not.toBeNull();
    expect(snap?.title).toBe('Fallback Thread');
    expect(snap?.lastAssistantItemId).toBe('a-1');
    expect(snap?.recentTurns).toEqual([
      { id: 'u-1', role: 'user', text: 'Revisa el bug de cache' },
      { id: 'a-1', role: 'assistant', text: 'Recomiendo limpiar la cache al cambiar de rama.' },
    ]);
  });

  it('resolveReferencedExistingThread resolves explicit thread topic references and deictic references without guessing on ties', async () => {
    const ctx = {
      workspaceId: 'ws-kite',
      stage: {
        workMode: 'chat' as const,
        threadSurface: 'thread' as const,
        activeOverlay: 'none' as const,
        selectedThreadId: 'thr-focused',
        selectedThreadTitle: 'Trailer Launch',
        selectedAgentId: null,
        openThreadIds: ['thr-focused'],
        focusedThreadId: 'thr-focused',
        splitPaneCount: 1,
        rightDockVisible: false,
        rightDockScopeKey: null,
        rightDockTabs: [],
        rightDockActiveTab: null,
        updatedAt: Date.now(),
      },
      activeThreads: [
        { id: 'thr-auth', title: 'Auth Refactor', provider: 'claude', status: 'idle', updatedAtUnixMs: 200 },
        { id: 'thr-billing', title: 'Billing Webhooks', provider: 'codex', status: 'idle', updatedAtUnixMs: 150 },
      ],
    };

    const byTopic = await resolveReferencedExistingThread(
      'Dile al hilo de Auth Refactor que aplique la recomendación 2',
      ctx
    );
    expect(byTopic).toEqual({ threadId: 'thr-auth', source: 'referenced' });

    const byDeictic = await resolveReferencedExistingThread(
      'En este hilo aplica lo que recomendó recién',
      ctx
    );
    expect(byDeictic).toEqual({ threadId: 'thr-focused', source: 'stage' });

    const ambiguousCtx = {
      ...ctx,
      activeThreads: [
        { id: 'thr-a1', title: 'Auth API v1', provider: 'claude', status: 'idle', updatedAtUnixMs: 200 },
        { id: 'thr-a2', title: 'Auth API v2', provider: 'codex', status: 'idle', updatedAtUnixMs: 200 },
      ],
    };
    const tied = await resolveReferencedExistingThread('En el hilo de auth haz la opción 1', ambiguousCtx);
    expect(tied).toBeNull();
  });

  it('buildEnrichedTurnContext auto-hydrates focused UI thread even outside an active voice session (Companion Bar / text)', async () => {
    publishStageSnapshot({
      workMode: 'chat',
      threadSurface: 'thread',
      selectedThreadId: 'thr-screen-9',
      selectedThreadTitle: 'Mobile Release QA',
      focusedThreadId: 'thr-screen-9',
    });

    vi.mocked(ipc.inspectChatThreadCompact).mockResolvedValue({
      ok: true,
      threadId: 'thr-screen-9',
      title: 'Mobile Release QA',
      status: 'idle',
      provider: 'antigravity',
      needsYou: false,
      lastAssistantItemId: 'a-99',
      recentTurns: [
        { id: 'u-98', role: 'user', text: '¿Qué conviene hacer con el APK?' },
        {
          id: 'a-99',
          role: 'assistant',
          text: 'Recomiendo: 1) Subir versionCode a 28. 2) Ejecutar pruebas de notificaciones.',
        },
      ],
    });

    const ctx = await buildEnrichedTurnContext('thread', 'ws-kite');
    expect(ctx.activeThreadContext?.threadId).toBe('thr-screen-9');
    expect(ctx.activeThreadContext?.source).toBe('stage');
    expect(ctx.activeThreadContext?.recentTurns[1].text).toContain('Subir versionCode a 28');
    expect(ctx.inspectedThreads?.['thr-screen-9']?.title).toBe('Mobile Release QA');
    expect(ctx.boundThreadRecentMessages).toHaveLength(2);
  });
});
