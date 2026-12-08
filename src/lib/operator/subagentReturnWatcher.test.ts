import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ctxClient } from './context/ctxClient';
import {
  findSubagentFindingInWorkingContext,
  getSessionWorkingContext,
  GLOBAL_WORKING_CONTEXT_SCOPE,
  MAX_ACTIONABLE_DIGEST_CHARS,
  resetWorkingContextForTests,
} from './context/workingContext';
import {
  handleSubagentSettlementEvent,
  hasActiveTrackedSubagents,
  resetSubagentReturnWatcherForTests,
  startSubagentReturnWatcher,
  trackDelegatedSubagent,
} from './subagentReturnWatcher';
import { voiceTurnArbitrator } from './voice/turnArbitrator';
import { voiceSessionStore } from './voice/voiceSessionStore';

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

describe('S3 — SubagentReturnWatcher Dual Actionable Returns, Reload Persistence & Companion/Global Scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ctxClient.resetForTests();
    resetSubagentReturnWatcherForTests();
    resetWorkingContextForTests();
    voiceTurnArbitrator.transition('idle');
    voiceSessionStore.stopSession();
    voiceSessionStore.setProgressUpdatesEnabled(true);
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  afterEach(() => {
    resetSubagentReturnWatcherForTests();
    voiceSessionStore.stopSession();
    voiceTurnArbitrator.transition('idle');
  });

  it('stores full output in CCR + project/session sharePut and records voice findingsSummary + actionableDigest <= 450 + ccrHash in WorkingContext and receipt', async () => {
    const spoken: string[] = [];
    voiceSessionStore.startSession('voice-parent-s3', 'thread');
    voiceTurnArbitrator.transition('listening');

    const rawReport = [
      '## Hallazgos',
      'Error TS2322 en `src/lib/operator/voice/zedVoice.ts` dentro de `reconnectVoiceStream`: tipo incompatible en el callback.',
      'Conclusión: actualizar la firma de `VoiceReconnectHandler` y agregar test unitario.',
    ].join('\n');

    const stop = startSubagentReturnWatcher({
      speak: (text) => {
        spoken.push(text);
      },
      isVoiceSessionOpen: () => true,
      readOutput: async () => rawReport,
      now: () => 200_000,
    });

    trackDelegatedSubagent({
      childThreadId: 'sub-child-1',
      parentThreadId: 'voice-parent-s3',
      role: 'Explorer',
      provider: 'claude',
      mode: 'explore',
      task: 'Diagnosticar reconexión de voz',
      workspaceId: 'ws-alpha',
      createdAt: 195_000,
    });

    const handled = await handleSubagentSettlementEvent({
      kind: 'subagentRunUpdated',
      threadId: 'voice-parent-s3',
      subagentId: 'sub-child-1',
      run: {
        childThreadId: 'sub-child-1',
        role: 'Explorer',
        status: 'completed',
      },
    });
    expect(handled).toBe(true);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).not.toContain('zedVoice.ts');

    const wc = getSessionWorkingContext('voice-parent-s3');
    const record = wc.findings.find((f) => f.subagentId === 'sub-child-1');
    expect(record).toBeTruthy();
    expect(record?.findingsSummary).toBeTruthy();
    expect(record?.actionableDigest).toBeTruthy();
    expect(record!.actionableDigest!.length).toBeLessThanOrEqual(MAX_ACTIONABLE_DIGEST_CHARS);
    expect(record?.actionableDigest).toContain('zedVoice.ts');
    expect(record?.actionableDigest).toContain('reconnectVoiceStream');
    expect(record?.ccrHash).toMatch(/^[0-9a-f]{8}$/);

    const ccrFull = await ctxClient.ccrRetrieve(record!.ccrHash!);
    expect(ccrFull).toContain('Diagnosticar reconexión de voz');
    expect(ccrFull).toContain('VoiceReconnectHandler');

    const projectShare = await ctxClient.shareGet('finding:sub-child-1', {
      scope: 'project',
      scopeId: 'ws-alpha',
    });
    expect(projectShare).toContain(`<<ccr:${record!.ccrHash}>>`);
    expect(projectShare).toContain('VoiceReconnectHandler');

    const sessionShare = await ctxClient.shareGet('finding:sub-child-1', {
      scope: 'session',
    });
    expect(sessionShare).toContain(`<<ccr:${record!.ccrHash}>>`);

    const turns = voiceSessionStore.getThreadVoiceTurns('voice-parent-s3');
    expect(turns).toHaveLength(1);
    const receiptData = turns[0]?.receipts?.[0]?.data as Record<string, unknown>;
    expect(receiptData.actionableDigest).toBe(record?.actionableDigest);
    expect(receiptData.ccrHash).toBe(record?.ccrHash);

    stop();
  });

  it('persists trackedSubagents across reloads, prunes stale entries, and tolerates corrupted localStorage', async () => {
    const now = 5_000_000;
    trackDelegatedSubagent({
      childThreadId: 'sub-persist-1',
      parentThreadId: 'voice-parent-reload',
      role: 'Auditor',
      mode: 'explore',
      task: 'Auditar permisos',
      workspaceId: 'ws-reload',
      createdAt: now - 5_000,
    });

    const persistedRaw = localStorage.getItem('kite.voiceTrackedSubagents.v1');
    expect(persistedRaw).toBeTruthy();
    expect(persistedRaw).toContain('sub-persist-1');

    // Simulate reload: reset in-memory state, keep persisted entries (+ one expired entry)
    resetSubagentReturnWatcherForTests();
    localStorage.setItem(
      'kite.voiceTrackedSubagents.v1',
      JSON.stringify([
        {
          childThreadId: 'sub-stale-expired',
          role: 'Old',
          task: 'Stale',
          createdAt: now - 40 * 60 * 1000,
        },
        {
          childThreadId: 'sub-persist-1',
          parentThreadId: 'voice-parent-reload',
          role: 'Auditor',
          mode: 'explore',
          task: 'Auditar permisos',
          workspaceId: 'ws-reload',
          createdAt: now - 5_000,
        },
      ])
    );

    const stop = startSubagentReturnWatcher({
      isVoiceSessionOpen: () => false,
      readOutput: async () => 'Permisos verificados en `src/auth/guard.ts`.',
      now: () => now,
    });

    expect(hasActiveTrackedSubagents()).toBe(true);
    const hydratedRaw = localStorage.getItem('kite.voiceTrackedSubagents.v1') || '';
    expect(hydratedRaw).not.toContain('sub-stale-expired');
    expect(hydratedRaw).toContain('sub-persist-1');

    const settled = await handleSubagentSettlementEvent({
      kind: 'subagentRunUpdated',
      subagentId: 'sub-persist-1',
      run: { childThreadId: 'sub-persist-1', role: 'Auditor', status: 'completed' },
    });
    expect(settled).toBe(true);
    expect(hasActiveTrackedSubagents()).toBe(false);
    expect(localStorage.getItem('kite.voiceTrackedSubagents.v1')).toBeNull();
    stop();

    // Corrupted localStorage must never throw
    resetSubagentReturnWatcherForTests();
    localStorage.setItem('kite.voiceTrackedSubagents.v1', '{bad-json');
    expect(hasActiveTrackedSubagents()).toBe(false);
  });

  it('supports global and Companion-bar scopes without boundThreadId or parentThreadId', async () => {
    const spoken: string[] = [];
    // Active voice session with no boundThreadId (Companion-bar / global scope)
    voiceSessionStore.startSession(null, 'orb');
    voiceTurnArbitrator.transition('listening');

    const stop = startSubagentReturnWatcher({
      speak: (text) => {
        spoken.push(text);
      },
      isVoiceSessionOpen: () => true,
      readOutput: async () => 'Fallo en `src/lib/remote/sync.ts`: timeout de red.',
      now: () => 300_000,
    });

    trackDelegatedSubagent({
      childThreadId: 'sub-companion-1',
      role: 'Explorer',
      mode: 'explore',
      task: 'Revisar sync remoto',
      workspaceId: 'ws-companion',
      createdAt: 299_000,
    });

    trackDelegatedSubagent({
      childThreadId: 'sub-global-1',
      role: 'Explorer',
      mode: 'explore',
      task: 'Revisar estado global',
      createdAt: 299_500,
    });

    const settledCompanion = await handleSubagentSettlementEvent({
      kind: 'subagentRunUpdated',
      subagentId: 'sub-companion-1',
      run: { childThreadId: 'sub-companion-1', role: 'Explorer', status: 'failed' },
    });
    expect(settledCompanion).toBe(true);

    const settledGlobal = await handleSubagentSettlementEvent({
      kind: 'subagentRunUpdated',
      subagentId: 'sub-global-1',
      run: { childThreadId: 'sub-global-1', role: 'Explorer', status: 'waiting' },
    });
    expect(settledGlobal).toBe(true);
    expect(spoken.length).toBeGreaterThanOrEqual(1);

    const companionWc = getSessionWorkingContext('companion:ws-companion');
    const companionRecord = companionWc.findings.find((f) => f.subagentId === 'sub-companion-1');
    expect(companionRecord?.status).toBe('failed');
    expect(companionRecord?.actionableDigest).toContain('sync.ts');
    expect(companionRecord?.ccrHash).toMatch(/^[0-9a-f]{8}$/);

    const globalWc = getSessionWorkingContext(GLOBAL_WORKING_CONTEXT_SCOPE);
    expect(globalWc.findings.some((f) => f.subagentId === 'sub-global-1' && f.status === 'waiting')).toBe(true);
    expect(findSubagentFindingInWorkingContext(null, 'sub-companion-1', 'ws-companion')?.subagentId).toBe(
      'sub-companion-1'
    );

    stop();
  });
});
