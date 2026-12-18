import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type { GlobalSubagentEntry } from '../../../lib/ipc/chat';
import type { SubagentRun } from '../../../types';
import { GlobalSubagentsView } from './GlobalSubagentsView';
import { SubagentRunCard } from './SubagentRunCard';
import { SubagentRunsOverview } from './SubagentRunsOverview';
import {
  getRunSilentMinutes,
  isRunStalled,
  SUBAGENT_SOFT_STALL_MS,
} from './subagentInspectorHelpers';

function makeRun(overrides: Partial<SubagentRun> = {}): SubagentRun {
  const now = Date.now();
  return {
    subagentId: 'sub-worker-1',
    parentThreadId: 'parent-1',
    parentToolCallId: 'call_spawn_1',
    role: 'Character Physics Engineer',
    provider: 'antigravity',
    model: 'gemini-4-neon',
    status: 'running',
    latestActivity: 'Running headless verification',
    stepCount: 8,
    items: [],
    startedAtUnixMs: now - 15 * 60_000,
    updatedAtUnixMs: now - 10_000,
    ...overrides,
  };
}

describe('Subagent Stalled / Silent state', () => {
  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('classifies stalled runs accurately without false positives on waiting or settled runs', () => {
    const now = 1_800_000_000_000;
    const fresh = makeRun({ startedAtUnixMs: now - 60_000, updatedAtUnixMs: now - 15_000 });
    expect(isRunStalled(fresh, now)).toBe(false);

    const explicitlyStalled = makeRun({
      stalled: true,
      updatedAtUnixMs: now - 12 * 60_000,
      stallReason: 'Silent for 12m on run_command: Godot — Assertion failed',
    });
    expect(isRunStalled(explicitlyStalled, now)).toBe(true);
    expect(getRunSilentMinutes(explicitlyStalled, now)).toBe(12);

    const fallbackSilent = makeRun({
      updatedAtUnixMs: now - SUBAGENT_SOFT_STALL_MS - 60_000,
    });
    expect(isRunStalled(fallbackSilent, now)).toBe(true);

    // Waiting for human approval or settled runs must never show as stalled.
    expect(isRunStalled(explicitlyStalled, now, true)).toBe(false);
    expect(isRunStalled(makeRun({ status: 'waiting', stalled: true, updatedAtUnixMs: now - 900_000 }), now)).toBe(false);
    expect(isRunStalled(makeRun({ status: 'completed', stalled: true, updatedAtUnixMs: now - 900_000 }), now)).toBe(false);
    expect(isRunStalled(makeRun({ status: 'failed', stalled: true, updatedAtUnixMs: now - 900_000 }), now)).toBe(false);
  });

  it('renders amber stalled badge, reason preview, and stop action on SubagentRunCard in EN and ES', () => {
    const now = Date.now();
    const onStop = vi.fn();
    const stalledRun = makeRun({
      stalled: true,
      stalledSinceUnixMs: now - 7 * 60_000,
      updatedAtUnixMs: now - 12 * 60_000,
      stallReason: 'Silent for 12m on run_command: Godot — Assertion failed: Player layer must be 2',
    });

    const { rerender } = render(
      <SubagentRunCard
        run={stalledRun}
        onInspect={vi.fn()}
        onStop={onStop}
      />,
    );

    const card = screen.getByTestId('subagent-run-card');
    expect(card.className).toContain('subagent-run-card--stalled');
    expect(card.getAttribute('data-stalled')).toBe('true');

    const badge = screen.getByTestId('subagent-run-card-stalled');
    expect(badge.textContent).toContain('Stalled');
    expect(badge.textContent).toContain('12m silent');
    expect(badge.getAttribute('title')).toContain('Assertion failed');
    expect(screen.getByText(/Assertion failed: Player layer must be 2/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Stop Character Physics Engineer/i }));
    expect(onStop).toHaveBeenCalledTimes(1);

    act(() => {
      setAppLocale('es');
    });
    rerender(
      <SubagentRunCard
        run={stalledRun}
        onInspect={vi.fn()}
        onStop={onStop}
      />,
    );
    expect(screen.getByTestId('subagent-run-card-stalled').textContent).toContain('Trabado');
    expect(screen.getByTestId('subagent-run-card-stalled').textContent).toContain('12m sin actividad');
  });

  it('surfaces stalled count badges in GlobalSubagentsView and SubagentRunsOverview', () => {
    const now = Date.now();
    const stalledRun = makeRun({
      subagentId: 'sub-hung',
      stalled: true,
      updatedAtUnixMs: now - 18 * 60_000,
      stallReason: 'Silent for 18m on run_command',
    });
    const healthyRun = makeRun({
      subagentId: 'sub-ok',
      role: 'World Assembly Engineer',
      updatedAtUnixMs: now - 5_000,
    });
    const entries: GlobalSubagentEntry[] = [
      {
        threadId: 'parent-1',
        threadTitle: 'Video Game Market Research And Strategy',
        workspaceId: 'ws-1',
        parentProvider: 'antigravity',
        parentModel: 'gemini-4-neon',
        hasPendingApproval: false,
        run: stalledRun,
      },
      {
        threadId: 'parent-1',
        threadTitle: 'Video Game Market Research And Strategy',
        workspaceId: 'ws-1',
        parentProvider: 'antigravity',
        parentModel: 'gemini-4-neon',
        hasPendingApproval: false,
        run: healthyRun,
      },
    ];

    render(
      <GlobalSubagentsView
        workspaceId="ws-1"
        entries={entries}
        totalCount={2}
        activeCount={2}
        loading={false}
        onInspectEntry={vi.fn()}
        onStopEntry={vi.fn()}
        onFocusThread={vi.fn()}
      />,
    );

    expect(screen.getByTestId('global-subagents-stalled-badge').textContent).toBe('1 stalled');
    expect(screen.getByTestId('global-subagent-group-stalled-badge').textContent).toBe('1 stalled');

    render(
      <SubagentRunsOverview
        runs={[stalledRun, healthyRun]}
        onInspectRun={vi.fn()}
        onStopRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('subagent-overview-stalled-badge').textContent).toBe('1 stalled');
  });
});
