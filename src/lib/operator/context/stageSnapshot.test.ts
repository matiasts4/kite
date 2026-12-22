import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emitThreadGridChanged } from '../../threadSplitNav';
import {
  formatStageSnapshotForPrompt,
  getLiveStageSnapshot,
  publishStageSnapshot,
  resetStageSnapshotForTests,
  subscribeStageSnapshot,
} from './stageSnapshot';

describe('stageSnapshot — Live UI Stage Tracking & Compact Prompt Formatting (S2)', () => {
  beforeEach(() => {
    resetStageSnapshotForTests();
  });

  afterEach(() => {
    resetStageSnapshotForTests();
  });

  it('publishes stage updates, deduplicates identical snapshots, and notifies subscribers', () => {
    let notifications = 0;
    const unsub = subscribeStageSnapshot(() => {
      notifications += 1;
    });

    publishStageSnapshot({
      workMode: 'agent',
      selectedAgentId: 'ag-1',
      selectedAgentName: 'Nova',
      rightDockVisible: true,
      rightDockTabs: ['browser', 'diffs'],
      rightDockActiveTab: 'browser',
      browserUrl: 'http://localhost:5173',
    });
    expect(notifications).toBe(1);

    // Identical state patch is a no-op
    publishStageSnapshot({
      workMode: 'agent',
      selectedAgentId: 'ag-1',
      selectedAgentName: 'Nova',
      rightDockVisible: true,
      rightDockTabs: ['browser', 'diffs'],
      rightDockActiveTab: 'browser',
      browserUrl: 'http://localhost:5173',
    });
    expect(notifications).toBe(1);

    const snap = getLiveStageSnapshot();
    expect(snap.workMode).toBe('agent');
    expect(snap.selectedAgentName).toBe('Nova');
    expect(snap.rightDockActiveTab).toBe('browser');
    unsub();
  });

  it('auto-syncs ThreadGrid splits from THREAD_GRID_CHANGED_EVENT', () => {
    getLiveStageSnapshot();
    emitThreadGridChanged(['thr-a', 'thr-b'], 'thr-b', 2);

    const snap = getLiveStageSnapshot();
    expect(snap.openThreadIds).toEqual(['thr-a', 'thr-b']);
    expect(snap.focusedThreadId).toBe('thr-b');
    expect(snap.splitPaneCount).toBe(2);
  });

  it('formats live stage into a compact <= 240-char (<70 token) prompt line', () => {
    const snap = publishStageSnapshot({
      workMode: 'chat',
      threadSurface: 'thread',
      selectedThreadId: 'thr-auth',
      selectedThreadTitle: 'Refactor Authentication & Session Flow',
      openThreadIds: ['thr-auth', 'thr-qa'],
      focusedThreadId: 'thr-auth',
      splitPaneCount: 2,
      rightDockVisible: true,
      rightDockTabs: ['browser', 'voice-transcript'],
      rightDockActiveTab: 'browser',
      browserUrl: 'http://localhost:5173/login',
    });

    const line = formatStageSnapshotForPrompt(snap);
    expect(line.length).toBeLessThanOrEqual(240);
    expect(line).toContain('vista=threads');
    expect(line).toContain('splits=2');
    expect(line).toContain('dock=browser');
    expect(line).toContain('localhost:5173/login');
  });

  it('tracks openThreads titles and sidebarVisible without exceeding the compact 240-char prompt budget', () => {
    const snap = publishStageSnapshot({
      workMode: 'chat',
      threadSurface: 'thread',
      sidebarVisible: false,
      openThreadIds: ['t-1', 't-2'],
      openThreads: [
        { id: 't-1', title: 'UI Polish' },
        { id: 't-2', title: 'Backend Tests' },
      ],
      focusedThreadId: 't-1',
      splitPaneCount: 2,
      rightDockVisible: false,
    });

    expect(snap.sidebarVisible).toBe(false);
    expect(snap.openThreads).toHaveLength(2);
    const line = formatStageSnapshotForPrompt(snap);
    expect(line.length).toBeLessThanOrEqual(240);
    expect(line).toContain('izq=cerrada');
    expect(line).toContain('UI Polish');
    expect(line).toContain('Backend Tests');
  });

  it('tracks live browser telemetry fields and formats compact status tags within 240 chars', () => {
    let notifications = 0;
    const unsub = subscribeStageSnapshot(() => {
      notifications += 1;
    });

    publishStageSnapshot({
      browserSurfaceId: 'surf-42',
      browserUrl: 'http://localhost:5173',
      browserTitle: 'Kite Preview',
      browserAgentControlled: true,
      browserTakeoverRequested: false,
      browserActiveStepLabel: null,
    });
    expect(notifications).toBe(1);
    expect(formatStageSnapshotForPrompt(getLiveStageSnapshot())).toContain(
      'browser=http://localhost:5173[agent-live]'
    );

    // Same browser fields are deduplicated
    publishStageSnapshot({
      browserSurfaceId: 'surf-42',
      browserUrl: 'http://localhost:5173',
      browserTitle: 'Kite Preview',
      browserAgentControlled: true,
      browserTakeoverRequested: false,
      browserActiveStepLabel: null,
    });
    expect(notifications).toBe(1);

    publishStageSnapshot({ browserActiveStepLabel: 'Clicking submit' });
    const stepLine = formatStageSnapshotForPrompt(getLiveStageSnapshot());
    expect(stepLine.length).toBeLessThanOrEqual(240);
    expect(stepLine).toContain('browser=http://localhost:5173[step:Clicking submit]');

    publishStageSnapshot({ browserTakeoverRequested: true, browserAgentControlled: false });
    const takeoverLine = formatStageSnapshotForPrompt(getLiveStageSnapshot());
    expect(takeoverLine.length).toBeLessThanOrEqual(240);
    expect(takeoverLine).toContain('browser=http://localhost:5173[takeover]');

    unsub();
  });
});
