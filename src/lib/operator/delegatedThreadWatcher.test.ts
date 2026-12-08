import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../ipc';
import { ctxClient } from './context/ctxClient';
import {
  getSessionWorkingContext,
  GLOBAL_WORKING_CONTEXT_SCOPE,
  MAX_ACTIONABLE_DIGEST_CHARS,
  resetWorkingContextForTests,
} from './context/workingContext';
import {
  composeDelegatedThreadReturnSpeech,
  handleDelegatedThreadSettlementEvent,
  hasActiveTrackedDelegatedThreads,
  isDelegatedThreadTracked,
  pollTrackedDelegatedThreadsOnce,
  resetDelegatedThreadWatcherForTests,
  startDelegatedThreadWatcher,
  trackDelegatedThread,
  wasDelegatedThreadRecentlyHandled,
} from './delegatedThreadWatcher';
import { executeLaunchAgentAction } from './executor/actions/launchAgent';
import { executeLaunchThreadAction } from './executor/actions/launchThread';
import { voiceTurnArbitrator } from './voice/turnArbitrator';
import { voiceSessionStore } from './voice/voiceSessionStore';
import { ExternalWorkStatusWatcher } from './workStatusWatcher';
import * as liveWorkRadar from './context/liveWorkRadar';

vi.mock('../ipc', async () => {
  const actual = await vi.importActual<typeof import('../ipc')>('../ipc');
  return {
    ...actual,
    invokeCommand: vi.fn(async () => ({})),
    listChatSummaries: vi.fn(async () => []),
    loadChatThread: vi.fn(async () => null),
    isTauriEnvironment: vi.fn(() => false),
  };
});

describe('S5 / T8 — Voice-Coupled Delegated Thread & Agent Return Watcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ctxClient.resetForTests();
    resetDelegatedThreadWatcherForTests();
    resetWorkingContextForTests();
    voiceTurnArbitrator.transition('idle');
    voiceSessionStore.stopSession();
    voiceSessionStore.setProgressUpdatesEnabled(true);
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  afterEach(() => {
    resetDelegatedThreadWatcherForTests();
    voiceSessionStore.stopSession();
    voiceTurnArbitrator.transition('idle');
  });

  it('summarizes a Voice-launched thread on chat-thread-event settlement, updates WorkingContext/timeline, and ignores manual sibling threads', async () => {
    const spoken: string[] = [];
    voiceSessionStore.startSession('voice-parent-1', 'thread');
    voiceTurnArbitrator.transition('listening');

    const stop = startDelegatedThreadWatcher({
      speak: (text) => {
        spoken.push(text);
      },
      isVoiceSessionOpen: () => true,
      readOutput: async (tid) =>
        tid === 'coupled-thread-1'
          ? '## Resumen\nSe corrigió la reconexión del stream en `src/lib/operator/voice/zedVoice.ts` y pasaron los tests.'
          : 'Respuesta de hilo manual',
      now: () => 100_000,
    });

    trackDelegatedThread({
      threadId: 'coupled-thread-1',
      parentThreadId: 'voice-parent-1',
      kind: 'thread',
      title: 'Refactor de voz',
      provider: 'claude',
      oddMode: true,
      task: 'Investigar y corregir reconexión de voz',
      workspaceId: 'ws-1',
      dispatchedAt: 95_000,
    });

    expect(hasActiveTrackedDelegatedThreads()).toBe(true);
    expect(isDelegatedThreadTracked('coupled-thread-1')).toBe(true);

    // Unrelated manual split-pane sibling thread MUST remain quiet (L4/T7 preserved)
    const ignored = await handleDelegatedThreadSettlementEvent({
      kind: 'threadSettled',
      threadId: 'manual-split-thread',
      status: 'idle',
      ok: true,
      isSubagent: false,
    });
    expect(ignored).toBe(false);
    expect(spoken).toHaveLength(0);

    // Voice-coupled thread settles -> spoken summary + timeline entry + WorkingContext
    const handled = await handleDelegatedThreadSettlementEvent({
      kind: 'threadSettled',
      threadId: 'coupled-thread-1',
      status: 'idle',
      ok: true,
      isSubagent: false,
    });
    expect(handled).toBe(true);
    expect(hasActiveTrackedDelegatedThreads()).toBe(false);
    expect(wasDelegatedThreadRecentlyHandled('coupled-thread-1')).toBe(true);

    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('Terminó el hilo «Refactor de voz»');
    expect(spoken[0]).not.toContain('zedVoice.ts');
    expect(spoken[0]).toContain('especificación');

    const turns = voiceSessionStore.getThreadVoiceTurns('voice-parent-1');
    expect(turns).toHaveLength(1);
    expect(turns[0]?.isProactiveReport).toBe(true);
    expect(turns[0]?.receipts?.[0]?.type).toBe('launch_thread');
    expect((turns[0]?.receipts?.[0]?.data as any)?.threadId).toBe('coupled-thread-1');

    const wc = getSessionWorkingContext('voice-parent-1');
    expect(wc.findings.some((f) => f.subagentId === 'coupled-thread-1' && f.status === 'completed')).toBe(true);

    stop();
  });

  it('detects fast 1-second completions via baselineAssistantItemId without re-announcing stale replies and re-arms on follow-up dispatches', async () => {
    const spoken: string[] = [];
    let currentThreadDoc: any = {
      status: 'idle',
      items: [{ id: 'asst-old-1', kind: 'assistant', text: 'Respuesta vieja previa.', createdAtUnixMs: 1000 }],
    };

    voiceSessionStore.startSession('voice-parent-2', 'thread');
    voiceTurnArbitrator.transition('listening');

    const stop = startDelegatedThreadWatcher({
      speak: (text) => {
        spoken.push(text);
      },
      isVoiceSessionOpen: () => true,
      readOutput: async () => currentThreadDoc.items[currentThreadDoc.items.length - 1].text,
      loadThread: async () => currentThreadDoc,
      pollIntervalMs: 60_000,
      now: () => 50_000,
    });

    trackDelegatedThread({
      threadId: 'existing-thread-1',
      parentThreadId: 'voice-parent-2',
      kind: 'thread',
      title: 'Auth audit',
      baselineAssistantItemId: 'asst-old-1',
      dispatchedAt: 49_500,
    });

    // While only the baseline reply exists, fallback poll MUST NOT falsely settle
    await pollTrackedDelegatedThreadsOnce();
    expect(spoken).toHaveLength(0);
    expect(isDelegatedThreadTracked('existing-thread-1')).toBe(true);

    // Thread finishes in <1s without ever being seen as 'running': new assistant item triggers settlement
    currentThreadDoc = {
      status: 'idle',
      items: [
        ...currentThreadDoc.items,
        { id: 'asst-new-2', kind: 'assistant', text: 'Auditoría lista: encontramos dos fugas de sesión.', createdAtUnixMs: 50_000 },
      ],
    };
    await pollTrackedDelegatedThreadsOnce();
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('dos fugas de sesión');
    expect(isDelegatedThreadTracked('existing-thread-1')).toBe(false);

    // Follow-up message to the same thread re-arms tracking cleanly
    trackDelegatedThread({
      threadId: 'existing-thread-1',
      parentThreadId: 'voice-parent-2',
      kind: 'thread',
      title: 'Auth audit',
      baselineAssistantItemId: 'asst-new-2',
      dispatchedAt: 55_000,
    });
    currentThreadDoc = {
      status: 'idle',
      items: [
        ...currentThreadDoc.items,
        { id: 'asst-new-3', kind: 'assistant', text: 'Ambas fugas ya fueron parcheadas con tests.', createdAtUnixMs: 56_000 },
      ],
    };
    await pollTrackedDelegatedThreadsOnce();
    expect(spoken).toHaveLength(2);
    expect(spoken[1]).toContain('parcheadas con tests');

    stop();
  });

  it('couples threads and agents automatically from executeLaunchThreadAction / executeLaunchAgentAction and prevents ExternalWorkStatusWatcher duplicates', async () => {
    voiceSessionStore.startSession('voice-parent-3', 'thread');

    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'create_general_chat') return { id: 'launched-thread-42' };
      if (cmd === 'dispatch_send') return { status: 'submitted' };
      if (cmd === 'list_agent_profiles') {
        return [{ id: 'agent-orion', name: 'Orion', engine: 'antigravity', pinned: true }];
      }
      if (cmd === 'create_agent_chat') return { id: 'launched-agent-chat-99' };
      if (cmd === 'start_agent_chat_turn') return { runId: 'run-99' };
      return {};
    });

    const threadReceipt = await executeLaunchThreadAction(
      {
        type: 'launch_thread',
        provider: 'claude',
        title: 'Plan de migración',
        body: 'Arma el plan de migración paso a paso',
        oddMode: true,
      },
      0,
      { workspaceId: 'ws-1', boundThreadId: 'voice-parent-3', voiceSessionActive: true, mode: 'thread' }
    );
    expect(threadReceipt.ok).toBe(true);
    expect(isDelegatedThreadTracked('launched-thread-42')).toBe(true);

    const agentReceipt = await executeLaunchAgentAction(
      {
        type: 'launch_agent',
        agentQuery: 'Orion',
        body: 'Audita los flujos de autenticación',
      },
      1,
      { workspaceId: 'ws-1', boundThreadId: 'voice-parent-3', voiceSessionActive: true, mode: 'thread' }
    );
    expect(agentReceipt.ok).toBe(true);
    expect(isDelegatedThreadTracked('launched-agent-chat-99')).toBe(true);

    // ExternalWorkStatusWatcher must skip emitting duplicate completion alerts for Voice-coupled agents
    const radarSpy = vi.spyOn(liveWorkRadar, 'buildLiveWorkRadar');
    radarSpy.mockResolvedValueOnce({
      agents: [{ id: 'agent-orion', kind: 'agent', name: 'Orion', provider: 'antigravity', status: 'running', threadId: 'launched-agent-chat-99', needsYou: false }],
      threads: [],
      subagents: [],
      suggestions: [],
      campaignProposals: [],
    } as any);
    const watcher = new ExternalWorkStatusWatcher({
      isVoiceSessionOpen: () => true,
      speak: vi.fn(),
    });
    await watcher.pollOnce(); // seed

    radarSpy.mockResolvedValueOnce({
      agents: [{ id: 'agent-orion', kind: 'agent', name: 'Orion', provider: 'antigravity', status: 'idle', threadId: 'launched-agent-chat-99', needsYou: false }],
      threads: [],
      subagents: [],
      suggestions: [],
      campaignProposals: [],
    } as any);
    const notices = await watcher.pollOnce();
    expect(notices).toEqual([]);
    watcher.stop();
  });

  it('composes clean waiting and failed speech summaries and untracks silently on manual stop', async () => {
    expect(
      composeDelegatedThreadReturnSpeech({
        kind: 'thread',
        name: 'Migración DB',
        status: 'waiting',
        findingsSummary: 'Necesita confirmar si migra las tablas legacy.',
      })
    ).toContain('El hilo «Migración DB» espera tu confirmación');

    expect(
      composeDelegatedThreadReturnSpeech({
        kind: 'agent',
        name: 'Orion',
        status: 'failed',
        errorDetail: 'Error de conexión con el repositorio',
      })
    ).toContain('El agente Orion se detuvo con un problema');

    trackDelegatedThread({
      threadId: 'stopped-thread-1',
      parentThreadId: 'voice-parent-1',
      kind: 'thread',
      title: 'Cancelado',
    });
    const handled = await handleDelegatedThreadSettlementEvent({
      kind: 'threadSettled',
      threadId: 'stopped-thread-1',
      status: 'idle',
      stopped: true,
      isSubagent: false,
    });
    expect(handled).toBe(false);
    expect(isDelegatedThreadTracked('stopped-thread-1')).toBe(false);
  });

  it('S3: persists dual CCR + project/session sharePut + WorkingContext actionableDigest <= 450 and supports global/Companion-bar scope without boundThreadId', async () => {
    const spoken: string[] = [];
    // Active voice session with NO boundThreadId (Companion bar / global scope)
    voiceSessionStore.startSession(null, 'orb');
    voiceTurnArbitrator.transition('listening');

    const rawThreadReply = [
      '## Resultado',
      'Se detectó un deadlock en `src-tauri/src/chat_commands/threads_cmd.rs` dentro de `inspect_chat_thread_compact`.',
      'Siguiente paso: liberar el lock antes de invocar `load_thread_snapshot`.',
    ].join('\n');

    const stop = startDelegatedThreadWatcher({
      speak: (text) => {
        spoken.push(text);
      },
      isVoiceSessionOpen: () => true,
      readOutput: async () => rawThreadReply,
      now: () => 400_000,
    });

    trackDelegatedThread({
      threadId: 'companion-thread-1',
      kind: 'thread',
      title: 'Diagnóstico lock',
      provider: 'claude',
      oddMode: false,
      task: 'Investigar deadlock en chat_commands',
      workspaceId: 'ws-comp',
      dispatchedAt: 395_000,
    });

    trackDelegatedThread({
      threadId: 'global-agent-1',
      kind: 'agent',
      agentName: 'Sentinel',
      task: 'Revisión global',
      dispatchedAt: 396_000,
    });

    const settledCompanion = await handleDelegatedThreadSettlementEvent({
      kind: 'threadSettled',
      threadId: 'companion-thread-1',
      status: 'idle',
      ok: true,
      isSubagent: false,
    });
    expect(settledCompanion).toBe(true);
    expect(spoken).toHaveLength(1);

    const wcCompanion = getSessionWorkingContext('companion:ws-comp');
    const finding = wcCompanion.findings.find((f) => f.subagentId === 'companion-thread-1');
    expect(finding).toBeTruthy();
    expect(finding?.findingsSummary).toBeTruthy();
    expect(finding?.actionableDigest).toBeTruthy();
    expect(finding!.actionableDigest!.length).toBeLessThanOrEqual(MAX_ACTIONABLE_DIGEST_CHARS);
    expect(finding?.actionableDigest).toContain('threads_cmd.rs');
    expect(finding?.actionableDigest).toContain('inspect_chat_thread_compact');
    expect(finding?.ccrHash).toMatch(/^[0-9a-f]{8}$/);

    const ccrFull = await ctxClient.ccrRetrieve(finding!.ccrHash!);
    expect(ccrFull).toContain('Investigar deadlock en chat_commands');
    expect(ccrFull).toContain('load_thread_snapshot');

    const projectShare = await ctxClient.shareGet('finding:companion-thread-1', {
      scope: 'project',
      scopeId: 'ws-comp',
    });
    expect(projectShare).toContain(`<<ccr:${finding!.ccrHash}>>`);

    const sessionShare = await ctxClient.shareGet('finding:companion-thread-1', {
      scope: 'session',
    });
    expect(sessionShare).toContain(`<<ccr:${finding!.ccrHash}>>`);

    const settledGlobal = await handleDelegatedThreadSettlementEvent({
      kind: 'threadSettled',
      threadId: 'global-agent-1',
      status: 'waiting',
      waitingForPermission: true,
      isSubagent: false,
    });
    expect(settledGlobal).toBe(true);

    const wcGlobal = getSessionWorkingContext(GLOBAL_WORKING_CONTEXT_SCOPE);
    expect(wcGlobal.findings.some((f) => f.subagentId === 'global-agent-1' && f.status === 'waiting')).toBe(true);

    stop();
  });
});
