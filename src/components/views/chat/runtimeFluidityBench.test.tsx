import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem, SubagentRun, SwarmState, Workspace } from '../../../types';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import { StatusBar } from '../../status-bar/StatusBar';
import {
  getDockScopeState,
  resetDockScopeStoreForTest,
  STORAGE_KEY_DOCK_SCOPES,
  STORAGE_KEY_VISIBLE,
} from '../../dock/dockScopeStore';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import {
  createWorkbenchState,
  loadWorkbenchState,
  saveWorkbenchState,
  WORKBENCH_STORAGE_KEY_PREFIX,
} from '../../../lib/workbench/workbenchStore';
import { groupTranscriptRows } from './ChatItemRow';
import {
  INITIAL_VISIBLE_TRANSCRIPT_ROWS,
  sliceTranscriptRowsByWindow,
} from './pane/transcriptWindow';
import { buildThreadTurns } from './ThreadTurnRail';
import {
  shouldDispatchThreadsChanged,
  type ChatSubagentEventPayload,
} from './hooks/useSubagentEvents';
import type { ChatThreadSummary } from '../../sidebar/types';

// Wrap ThreadRosterRow so we accurately count real renders BOTH before (plain FC)
// and after (React.memo) without altering memoization semantics.
const rowRenderCounter = { count: 0 };

vi.mock('../../sidebar/thread-roster/ThreadRosterRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../sidebar/thread-roster/ThreadRosterRow')>();
  const origObj = actual.ThreadRosterRow as unknown as {
    $$typeof?: symbol;
    type?: React.ComponentType<Record<string, unknown>>;
    compare?: (prev: Record<string, unknown>, next: Record<string, unknown>) => boolean;
  };
  const origFn = actual.ThreadRosterRow as unknown as React.ComponentType<Record<string, unknown>>;

  const isMemo = Boolean(
    origObj && typeof origObj === 'object' && origObj.$$typeof === Symbol.for('react.memo') && origObj.type
  );
  const WrappedRow = isMemo
    ? React.memo((props: Record<string, unknown>) => {
        rowRenderCounter.count += 1;
        const Inner = origObj.type!;
        return <Inner {...props} />;
      }, origObj.compare)
    : (props: Record<string, unknown>) => {
        rowRenderCounter.count += 1;
        const Inner = origFn;
        return <Inner {...props} />;
      };

  return {
    ...actual,
    ThreadRosterRow: WrappedRow,
  };
});

vi.mock('../../../lib/ipc/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/chat')>();
  return {
    ...actual,
    searchChatThreads: vi.fn().mockResolvedValue({ query: '', matches: [] }),
  };
});

vi.mock('../../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => ({ nodes: [], connectedNodes: [] }),
}));

vi.mock('../../../lib/remote/remoteNodeStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/remote/remoteNodeStore')>();
  return {
    ...actual,
    useAllRemoteThreads: () => [],
    useAllRemoteThreadSummaries: () => [],
  };
});

import { ThreadRoster } from '../../sidebar/ThreadRoster';

interface MsSummary {
  trials: number;
  medianMs: number;
  minMs: number;
  maxMs: number;
}

function summarizeMs(samples: number[]): MsSummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const median =
    n === 0
      ? 0
      : n % 2 === 1
        ? sorted[(n - 1) / 2]!
        : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    trials: n,
    medianMs: round(median),
    minMs: round(sorted[0] ?? 0),
    maxMs: round(sorted[n - 1] ?? 0),
  };
}

function medianValue(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

function makeItem(overrides: Partial<ChatItem> & { id: string; kind: ChatItem['kind'] }): ChatItem {
  return {
    text: '',
    title: null,
    detail: null,
    status: 'completed',
    streaming: false,
    exitCode: null,
    createdAtUnixMs: 1_760_000_000_000,
    attachments: [],
    ...overrides,
  };
}

function buildLongThreadFixture(prefix: string): {
  items: ChatItem[];
  subagentRuns: SubagentRun[];
} {
  const items: ChatItem[] = [];
  const subagentRuns: SubagentRun[] = [];

  // 30 turns, 1,000 items total, 15 delegated subagents
  for (let turn = 1; turn <= 30; turn += 1) {
    items.push(
      makeItem({
        id: `${prefix}-user-${turn}`,
        kind: 'user',
        text: `Turn ${turn}: Analyze module #${turn} and verify invariants`,
        createdAtUnixMs: 1_760_000_000_000 + turn * 60_000,
      }),
    );

    const toolsInTurn = turn <= 20 ? 32 : 30;
    for (let t = 1; t <= toolsInTurn; t += 1) {
      if (t === 1 && turn <= 15) {
        const subId = `${prefix}-sub-${turn}`;
        const callId = `${prefix}-call-sub-${turn}`;
        items.push(
          makeItem({
            id: callId,
            kind: 'tool',
            toolKind: 'subagent',
            title: `Explorer ${turn}`,
            detail: `Inspecting slice ${turn}`,
            status: turn < 15 ? 'completed' : 'running',
            streaming: turn === 15,
            subagentMeta: {
              subagentId: subId,
              action: 'spawn',
              role: `Explorer ${turn}`,
              childThreadId: `${prefix}-child-${turn}`,
              status: turn < 15 ? 'completed' : 'running',
              stepCount: 10,
              latestActivity: `Step 10 in slice ${turn}`,
            },
          }),
        );
        subagentRuns.push({
          subagentId: subId,
          parentThreadId: `${prefix}-thread`,
          parentToolCallId: callId,
          childThreadId: `${prefix}-child-${turn}`,
          role: `Explorer ${turn}`,
          provider: 'antigravity',
          model: 'gemini-4-argon',
          status: turn < 15 ? 'completed' : 'running',
          stepCount: 10,
          latestActivity: `Step 10 in slice ${turn}`,
          startedAtUnixMs: 1_760_000_000_000 + turn * 60_000,
          updatedAtUnixMs: 1_760_000_000_000 + turn * 60_000 + 5_000,
          items: [],
        });
      } else {
        items.push(
          makeItem({
            id: `${prefix}-tool-${turn}-${t}`,
            kind: 'tool',
            title: `Read src/mod_${turn}_${t}.ts`,
            detail: `src/mod_${turn}_${t}.ts`,
            filePath: `src/mod_${turn}_${t}.ts`,
          }),
        );
      }
    }

    items.push(
      makeItem({
        id: `${prefix}-asst-${turn}`,
        kind: 'assistant',
        text: `Summary for turn ${turn}: completed ${toolsInTurn} tool checks cleanly.`,
        streaming: turn === 30,
      }),
    );
  }

  return { items, subagentRuns };
}

function isDockScopeStorageKey(key: string): boolean {
  return (
    key === STORAGE_KEY_DOCK_SCOPES ||
    key === STORAGE_KEY_VISIBLE ||
    key.startsWith('kite.dock.scope.') ||
    key.startsWith('kite-code.right-dock.')
  );
}

describe('Runtime Fluidity Baseline Benchmark Harness (T1 / S8)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    window.localStorage.clear();
    resetDockScopeStoreForTest();
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
    window.localStorage.clear();
    resetDockScopeStoreForTest();
  });

  it('captures the 7 deterministic frontend fluidity baseline metrics', async () => {
    const envMap = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    const fullBench = envMap?.KITE_FLUIDITY_BENCH === '1';
    const trials = fullBench ? 7 : 1;

    // 1. statusBarReflows: 60 child/class/style mutations inside .workspace-shell
    const statusBarSamples: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      const host = document.createElement('div');
      const shell = document.createElement('div');
      shell.className = 'workspace-shell';
      const sidebar = document.createElement('aside');
      sidebar.className = 'sidebar';
      const content = document.createElement('div');
      content.className = 'workspace-main';
      shell.appendChild(sidebar);
      shell.appendChild(content);
      const statusMount = document.createElement('div');
      host.appendChild(shell);
      host.appendChild(statusMount);
      document.body.appendChild(host);

      const rectSpy = vi.spyOn(sidebar, 'getBoundingClientRect').mockReturnValue({
        width: 252,
        height: 800,
        top: 0,
        left: 0,
        right: 252,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);

      const view = render(<StatusBar />, { container: statusMount });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      // Reset count after initial mount so we strictly measure mutation-driven reflows
      rectSpy.mockClear();

      await act(async () => {
        for (let i = 0; i < 60; i += 1) {
          if (i % 3 === 0) {
            const node = document.createElement('span');
            node.textContent = `tok-${i}`;
            content.appendChild(node);
          } else if (i % 3 === 1) {
            content.classList.toggle('is-streaming');
          } else {
            content.style.transform = `translate3d(0, ${i}px, 0)`;
          }
          // Yield a turn so MutationObserver delivers each mutation callback
          await new Promise((r) => setTimeout(r, 0));
        }
      });

      statusBarSamples.push(rectSpy.mock.calls.length);
      rectSpy.mockRestore();
      view.unmount();
      host.remove();
    }

    // 2. dockScopeRehydrations: write 10 unrelated workbench keys, re-read dockScopeStore
    const dockRehydrationSamples: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      window.localStorage.clear();
      resetDockScopeStoreForTest();
      // Prime initial hydration
      getDockScopeState('thread:bench-1');

      const getItemSpy = vi.spyOn(window.localStorage, 'getItem');
      for (let i = 0; i < 10; i += 1) {
        window.localStorage.setItem(
          `${WORKBENCH_STORAGE_KEY_PREFIX}:thread:bench-${t}-${i}`,
          JSON.stringify({ schemaVersion: 1, dummy: i }),
        );
        getDockScopeState('thread:bench-1');
      }

      const dockGetCalls = getItemSpy.mock.calls.filter(([key]) =>
        isDockScopeStorageKey(String(key ?? '')),
      ).length;
      getItemSpy.mockRestore();
      dockRehydrationSamples.push(dockGetCalls);
    }

    // 3. indicatorStorageReads: 5 running <AgentStatusIndicator /> across 10 rerenders
    const indicatorReadSamples: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      const getItemSpy = vi.spyOn(window.localStorage, 'getItem');
      const statuses = [0, 1, 2, 3, 4];
      const view = render(
        <div>
          {statuses.map((idx) => (
            <AgentStatusIndicator key={idx} status="running" size={14} className="r-0" />
          ))}
        </div>,
      );
      for (let r = 1; r <= 10; r += 1) {
        view.rerender(
          <div>
            {statuses.map((idx) => (
              <AgentStatusIndicator key={idx} status="running" size={14} className={`r-${r}`} />
            ))}
          </div>,
        );
      }
      indicatorReadSamples.push(getItemSpy.mock.calls.length);
      getItemSpy.mockRestore();
      view.unmount();
    }

    // 4. threadRosterSwitchRenders: 50-thread roster switch from thread-1 -> thread-2
    // Distribute 50 threads across 10 workspaces (5 each <= MAX_COLLAPSED_WORKSPACE_THREADS=6)
    // so all 50 ThreadRosterRow instances stay mounted and visible.
    const rosterWorkspaces: Workspace[] = Array.from({ length: 10 }, (_, w) => ({
      id: `ws-bench-${w + 1}`,
      displayName: `Bench Workspace ${w + 1}`,
      createdAtUnixMs: 1,
      lastOpenedAtUnixMs: 1,
      pinned: false,
      available: true,
    }));
    const rosterThreads: ChatThreadSummary[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `thread-${idx + 1}`,
      title: `Benchmark thread ${idx + 1}`,
      workspaceId: `ws-bench-${Math.floor(idx / 5) + 1}`,
      status: idx < 5 ? 'running' : 'idle',
      updatedAtUnixMs: 1_760_000_000_000 - idx * 10_000,
    }));
    const rosterSwitchRenders: number[] = [];
    const rosterSwitchMs: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      rowRenderCounter.count = 0;
      const view = render(
        <ThreadRoster
          threads={rosterThreads}
          workspaces={rosterWorkspaces}
          selectedThreadId="thread-1"
          onSelectThread={() => undefined}
        />,
      );
      rowRenderCounter.count = 0;

      const t0 = performance.now();
      view.rerender(
        <ThreadRoster
          threads={rosterThreads}
          workspaces={rosterWorkspaces}
          selectedThreadId="thread-2"
          onSelectThread={() => undefined}
        />,
      );
      rosterSwitchMs.push(performance.now() - t0);
      rosterSwitchRenders.push(rowRenderCounter.count);
      view.unmount();
    }

    // 5. workbenchSwitchStorageOps: 10 A<->B warm switches via loadWorkbenchState/saveWorkbenchState
    const workbenchGetSamples: number[] = [];
    const workbenchSetSamples: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      window.localStorage.clear();
      const stateA = createWorkbenchState(
        { id: 'tab-a', kind: 'thread', title: 'Thread A', resourceKey: 'thread:bench-a' },
        { workspaceId: 'thread:bench-a' },
      );
      const stateB = createWorkbenchState(
        { id: 'tab-b', kind: 'thread', title: 'Thread B', resourceKey: 'thread:bench-b' },
        { workspaceId: 'thread:bench-b' },
      );
      saveWorkbenchState(stateA);
      saveWorkbenchState(stateB);

      const getSpy = vi.spyOn(window.localStorage, 'getItem');
      const setSpy = vi.spyOn(window.localStorage, 'setItem');
      for (let s = 0; s < 10; s += 1) {
        const loadedA = loadWorkbenchState(undefined, 'thread:bench-a');
        saveWorkbenchState({ ...loadedA, revision: loadedA.revision + 1 });
        const loadedB = loadWorkbenchState(undefined, 'thread:bench-b');
        saveWorkbenchState({ ...loadedB, revision: loadedB.revision + 1 });
      }
      workbenchGetSamples.push(getSpy.mock.calls.length);
      workbenchSetSamples.push(setSpy.mock.calls.length);
      getSpy.mockRestore();
      setSpy.mockRestore();
    }

    // 6. transcriptPipelineMs: 1,000-item / 15-subagent fixture + A<->B toggle
    const fixtureA = buildLongThreadFixture('benchA');
    const fixtureB = buildLongThreadFixture('benchB');
    const pipelineMsSamples: number[] = [];
    let initialUnderlyingItems = 0;
    expect(fixtureA.items).toHaveLength(1000);
    expect(fixtureA.subagentRuns).toHaveLength(15);

    for (let t = 0; t < trials; t += 1) {
      const t0 = performance.now();
      const rowsA = groupTranscriptRows(fixtureA.items);
      buildThreadTurns(fixtureA.items, true);
      const winA = sliceTranscriptRowsByWindow(rowsA, INITIAL_VISIBLE_TRANSCRIPT_ROWS);

      const rowsB = groupTranscriptRows(fixtureB.items);
      buildThreadTurns(fixtureB.items, true);
      sliceTranscriptRowsByWindow(rowsB, INITIAL_VISIBLE_TRANSCRIPT_ROWS);

      const rowsA2 = groupTranscriptRows(fixtureA.items);
      buildThreadTurns(fixtureA.items, true);
      sliceTranscriptRowsByWindow(rowsA2, INITIAL_VISIBLE_TRANSCRIPT_ROWS);
      pipelineMsSamples.push(performance.now() - t0);

      initialUnderlyingItems = winA.reduce(
        (sum, row) => sum + (row.kind === 'work' || row.kind === 'subagentGroup' ? row.items.length : 1),
        0,
      );
    }

    // 7. swarmEventFanout: 20 swarmStateUpdated payloads with unchanged member status
    const swarmFanoutSamples: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      const seen = new Map<string, string>();
      let dispatches = 0;
      for (let i = 0; i < 20; i += 1) {
        const swarmState: SwarmState = {
          swarmId: 'swarm-bench-1',
          title: 'Benchmark Swarm',
          members: [
            {
              name: 'worker-1',
              role: 'hunter',
              state: 'working',
              currentActivity: `Step ${i}`,
              channels: ['main'],
            },
            {
              name: 'worker-2',
              role: 'tester',
              state: 'waiting',
              currentActivity: 'Idle',
              channels: ['main'],
            },
          ],
          posts: [
            {
              seq: i + 1,
              author: 'worker-1',
              channel: 'main',
              text: `Progress update ${i}`,
              mentions: [],
              createdAtUnixMs: 1_760_000_000_000 + i * 500,
            },
          ],
          channels: [{ name: 'main' }],
        };
        const payload: ChatSubagentEventPayload = {
          kind: 'swarmStateUpdated',
          threadId: 'thread-bench-swarm',
          swarmState,
        };
        if (shouldDispatchThreadsChanged(payload, seen)) {
          dispatches += 1;
        }
      }
      swarmFanoutSamples.push(dispatches);
    }

    // Sanity invariants only (pass both BEFORE and AFTER while recording real numbers)
    expect(statusBarSamples.length).toBe(trials);
    expect(dockRehydrationSamples.length).toBe(trials);
    expect(indicatorReadSamples.length).toBe(trials);
    expect(rosterSwitchRenders.length).toBe(trials);
    expect(workbenchGetSamples.length).toBe(trials);
    expect(pipelineMsSamples.length).toBe(trials);
    expect(swarmFanoutSamples.length).toBe(trials);
    expect(initialUnderlyingItems).toBeGreaterThan(0);

    if (fullBench) {
      const workbenchGetOps = medianValue(workbenchGetSamples);
      const workbenchSetOps = medianValue(workbenchSetSamples);
      const report = {
        phase: 'before',
        capturedAt: new Date().toISOString(),
        trials,
        errors: 0,
        metrics: {
          statusBarReflows: medianValue(statusBarSamples),
          dockScopeRehydrations: medianValue(dockRehydrationSamples),
          indicatorStorageReads: medianValue(indicatorReadSamples),
          threadRosterSwitchRenders: medianValue(rosterSwitchRenders),
          threadRosterSwitchMs: summarizeMs(rosterSwitchMs),
          workbenchSwitchStorageOps: {
            getItemCalls: workbenchGetOps,
            setItemCalls: workbenchSetOps,
            totalOps: workbenchGetOps + workbenchSetOps,
          },
          transcriptPipelineMs: {
            ...summarizeMs(pipelineMsSamples),
            initialUnderlyingItems,
          },
          swarmEventFanout: medianValue(swarmFanoutSamples),
        },
        rawTrials: {
          statusBarReflows: statusBarSamples,
          dockScopeRehydrations: dockRehydrationSamples,
          indicatorStorageReads: indicatorReadSamples,
          threadRosterSwitchRenders: rosterSwitchRenders,
          threadRosterSwitchMs: rosterSwitchMs.map((v) => Math.round(v * 1000) / 1000),
          workbenchGetItemCalls: workbenchGetSamples,
          workbenchSetItemCalls: workbenchSetSamples,
          transcriptPipelineMs: pipelineMsSamples.map((v) => Math.round(v * 1000) / 1000),
          swarmEventFanout: swarmFanoutSamples,
        },
      };
      console.log(`RUNTIME_FLUIDITY_FE_BENCH_JSON:${JSON.stringify(report)}`);
    }
  });
});
