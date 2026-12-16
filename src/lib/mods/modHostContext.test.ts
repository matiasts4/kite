import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  batchPublishModHostSlices,
  deriveLegacyModRuntimeData,
  evaluateModShowWhen,
  getModHostSlice,
  getModHostSnapshot,
  getRequiredModDataSlices,
  publishModHostSlice,
  resetModHostStoreForTests,
  resolveModToneRules,
  subscribeRequiredModDataSlices,
} from './modHostContext';
import { registerInstalledMod, resetModRegistryForTests } from './modRegistry';
import { disableMod, enableMod, resetRegionModsState } from './modRuntime';
import {
  useLegacyModRuntimeData,
  useModHostSlice,
  useModHostSnapshot,
  useRequiredModDataSlices,
} from './useModHostSlice';

describe('ModHostContext v2 & useModHostSlice', () => {
  beforeEach(() => {
    localStorage.clear();
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
  });

  it('starts with zero required slices when no mods are enabled and no slice hooks are mounted', () => {
    expect(getRequiredModDataSlices().size).toBe(0);
    const snap = getModHostSnapshot();
    expect(snap.quotas.summaryPct).toBeNull();
    expect(snap.oddSpecs).toEqual([]);
    expect(snap.agents).toEqual([]);
    expect(snap.asks).toEqual([]);
    expect(snap.ports).toEqual([]);
  });

  it('activates only slices used by mounted subscribers or enabled mods and deactivates cleanly', () => {
    const notifications: string[][] = [];
    const unsubscribe = subscribeRequiredModDataSlices((slices) => {
      notifications.push(Array.from(slices).sort());
    });

    const hook = renderHook(() => useModHostSlice('ports'));
    expect(Array.from(getRequiredModDataSlices())).toEqual(['ports']);

    enableMod('quotas', 'status-bar');
    expect(Array.from(getRequiredModDataSlices()).sort()).toEqual(['ports', 'quotas']);

    registerInstalledMod({
      schemaVersion: 2,
      id: 'approvals-test',
      name: 'Approvals Test',
      version: '1.0.0',
      description: 'Watches asks and threads',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      category: 'workflow',
      runtimeKind: 'declarative',
      tags: ['asks'],
      iconName: 'activity',
      allowedRegions: ['sidebar.top-bar', 'status-bar'],
      defaultRegion: 'sidebar.top-bar',
      dataSources: ['asks', 'threads'],
      widgets: [{ id: 'w1', kind: 'status-pill', label: 'Asks' }],
    });
    enableMod('approvals-test');
    expect(Array.from(getRequiredModDataSlices()).sort()).toEqual([
      'asks',
      'ports',
      'quotas',
      'threads',
    ]);

    disableMod('quotas');
    disableMod('approvals-test');
    hook.unmount();

    expect(getRequiredModDataSlices().size).toBe(0);
    expect(notifications.length).toBeGreaterThanOrEqual(3);
    unsubscribe();
  });

  it('isolates slice re-renders so updating unrelated slices does not re-render a subscriber', () => {
    let quotasRenderCount = 0;
    const quotasHook = renderHook(() => {
      quotasRenderCount += 1;
      return useModHostSlice('quotas');
    });

    expect(quotasRenderCount).toBe(1);

    act(() => {
      publishModHostSlice('git', {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        branch: 'feat/mod-v2',
        ahead: 2,
        behind: 0,
        changedCount: 5,
        modifiedFiles: [{ path: 'src/App.tsx', status: 'M', insertions: 12, deletions: 4 }],
        worktrees: [],
      });
    });

    // Unrelated git publish must NOT re-render quotas subscriber!
    expect(quotasRenderCount).toBe(1);
    expect(getModHostSlice('git').changedCount).toBe(5);

    act(() => {
      publishModHostSlice('quotas', {
        lowestRemainingPct: 34,
        summaryPct: 34,
        statusTone: 'warn',
        activeLabel: 'Provider A 34%',
        resetLabel: '2h 15m',
        providers: [
          {
            provider: 'provider-a',
            label: 'Provider A',
            remainingPct: 34,
            resetLabel: '2h 15m',
            tone: 'warn',
          },
        ],
        updatedAtMs: 1_700_000_000_000,
      });
    });

    expect(quotasRenderCount).toBe(2);
    expect(quotasHook.result.current.lowestRemainingPct).toBe(34);
    expect(quotasHook.result.current.statusTone).toBe('warn');
  });

  it('batches multi-slice publishes atomically and derives live legacy 15-key ModRuntimeDataContext', () => {
    const snapHook = renderHook(() => useModHostSnapshot());
    const legacyHook = renderHook(() => useLegacyModRuntimeData());
    const reqHook = renderHook(() => useRequiredModDataSlices());

    expect(reqHook.result.current.size).toBe(0);

    act(() => {
      batchPublishModHostSlices({
        quotas: {
          lowestRemainingPct: 72,
          summaryPct: 72,
          statusTone: 'ok',
          activeLabel: 'Cloud 72%',
          providers: [],
          updatedAtMs: 100,
        },
        tasks: {
          pendingCount: 4,
          inProgressCount: 2,
          completedCount: 11,
          totalCount: 17,
          items: [],
        },
        skills: [
          { id: 'odd', name: 'odd-workflow', pinned: true },
          { id: 'qa', name: 'kite-desktop-qa' },
        ],
        git: {
          workspaceId: 'ws-kite',
          workspaceName: 'kite-app',
          branch: 'main',
          ahead: 1,
          behind: 0,
          changedCount: 9,
          modifiedFiles: [],
          worktrees: [],
        },
        agents: [
          { id: 'a1', name: 'Worker 1', status: 'running' },
          { id: 'a2', name: 'Worker 2', status: 'needs-you' },
          { id: 'a3', name: 'Worker 3', status: 'idle' },
        ],
        asks: [
          {
            id: 'ask-1',
            kind: 'approval',
            title: 'Run tests',
            threadId: 't1',
            createdAtMs: 100,
          },
          {
            id: 'ask-2',
            kind: 'show-question',
            title: 'Pick theme',
            threadId: 't2',
            createdAtMs: 101,
          },
        ],
        threads: [
          { id: 't1', title: 'Platform v2', status: 'running', isActive: true },
          { id: 't2', title: 'Layout Grid', status: 'idle' },
        ],
        session: {
          workspaceId: 'ws-kite',
          workspaceName: 'kite-app',
          activeThreadId: 't1',
          activeThreadTitle: 'Platform v2',
          effectiveMode: 'chat',
          elapsedMinutes: 75,
          elapsedLabel: '1h 15m',
          startedAtMs: 0,
        },
      });
    });

    expect(snapHook.result.current.skills).toHaveLength(2);
    const legacy = deriveLegacyModRuntimeData(snapHook.result.current);
    expect(legacy).toEqual({
      workspaceName: 'kite-app',
      workspaceChangedCount: 9,
      agentsTotalCount: 3,
      agentsRunningCount: 1,
      agentsNeedsYouCount: 2,
      threadsTotalCount: 2,
      threadsActiveTitle: 'Platform v2',
      quotasSummaryPct: 72,
      quotasStatusTone: 'ok',
      quotasActiveLabel: 'Cloud 72%',
      tasksPendingCount: 4,
      tasksInProgressCount: 2,
      tasksCompletedCount: 11,
      sessionElapsedLabel: '1h 15m',
      skillsTotalCount: 2,
      mcpReadyCount: 0,
      mcpTotalCount: 0,
      contextOccupancyPct: 0,
      contextSavedPct: 0,
    });
    expect(legacyHook.result.current).toEqual(legacy);
  });

  it('evaluates declarative showWhen and toneRules safely without eval', () => {
    publishModHostSlice('asks', [
      { id: 'ask-1', kind: 'approval', title: 'Approve write', threadId: 't1', createdAtMs: 1 },
    ]);
    publishModHostSlice('quotas', {
      lowestRemainingPct: 12,
      summaryPct: 12,
      statusTone: 'danger',
      activeLabel: '12%',
      providers: [],
      updatedAtMs: 1,
    });

    const snap = getModHostSnapshot();
    expect(evaluateModShowWhen({ key: 'asks.length', op: 'gt', value: 0 }, snap)).toBe(true);
    expect(evaluateModShowWhen({ key: 'asks', op: 'nonEmpty' }, snap)).toBe(true);
    expect(evaluateModShowWhen({ key: 'ports', op: 'nonEmpty' }, snap)).toBe(false);
    expect(evaluateModShowWhen({ key: 'quotas.statusTone', op: 'eq', value: 'danger' }, snap)).toBe(
      true
    );
    expect(evaluateModShowWhen({ key: 'quotas.summaryPct', op: 'gte', value: 12 }, snap)).toBe(
      true
    );
    expect(evaluateModShowWhen({ key: '__proto__.polluted', op: 'truthy' }, snap)).toBe(false);

    const tone = resolveModToneRules(
      [
        { when: { key: 'quotas.statusTone', op: 'eq', value: 'danger' }, tone: 'danger' },
        { when: { key: 'asks.length', op: 'gt', value: 0 }, tone: 'warn' },
      ],
      snap,
      'neutral'
    );
    expect(tone).toBe('danger');
  });

  it('avoids redundant notifications when publishing referentially identical slices', () => {
    const listener = vi.fn();
    const unsub = subscribeRequiredModDataSlices(listener);
    const ports = getModHostSlice('ports');
    publishModHostSlice('ports', ports);
    expect(listener).not.toHaveBeenCalled();
    unsub();
  });
});
