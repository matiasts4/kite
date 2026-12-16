import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  batchPublishModHostSlices,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import {
  MOD_FOCUS_AGENT_EVENT,
  MOD_FOCUS_THREAD_EVENT,
} from '../../../lib/mods/modIntentDispatcher';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
import { FocusTimerMod } from './FocusTimerMod';
import { resetFocusTimerStoreForTests } from './focusTimerModStore';
import { KiteVerseMod } from './KiteVerseMod';

const LIVE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 4,
  agentsTotalCount: 5,
  agentsRunningCount: 2,
  agentsNeedsYouCount: 1,
  threadsTotalCount: 9,
  threadsActiveTitle: 'Shell Layout Polish',
  quotasSummaryPct: 42,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 42%',
  tasksPendingCount: 2,
  tasksInProgressCount: 1,
  tasksCompletedCount: 5,
  sessionElapsedLabel: '12m',
  skillsTotalCount: 8,
};

const STANDBY_DATA: ModRuntimeDataContext = {
  ...LIVE_DATA,
  workspaceChangedCount: 0,
  agentsTotalCount: 0,
  agentsRunningCount: 0,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: '',
};

describe('FocusTimerMod Sprint mode & KiteVerseMod (S3)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
    resetModHostStoreForTests();
    resetFocusTimerStoreForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
    resetModHostStoreForTests();
    vi.useRealTimers();
  });

  describe('FocusTimerMod Sprint mode', () => {
    it('renders FocusTimerMod in Sprint mode with presets, +1m, daily streak, and status-bar projection', () => {
      vi.useFakeTimers();
      const onOpenInDock = vi.fn();
      const { rerender } = render(
        <FocusTimerMod initialMode="sprint" region="right-dock" data={LIVE_DATA} onAction={vi.fn()} />
      );

      expect(screen.getByTestId('mod-focus-timer')).toBeTruthy();
      expect(screen.getByTestId('focus-timer-readout').textContent).toBe('05:00');
      expect(screen.getByTestId('focus-timer-sprint-streak').textContent).toContain('0');

      fireEvent.click(screen.getByRole('button', { name: '3m' }));
      expect(screen.getByTestId('focus-timer-readout').textContent).toBe('03:00');

      fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
      act(() => {
        vi.advanceTimersByTime(155_000);
      });
      expect(screen.getByTestId('focus-timer-readout').textContent).toBe('00:25');

      fireEvent.click(screen.getByTestId('focus-timer-add-min-btn'));
      expect(screen.getByTestId('focus-timer-readout').textContent).toBe('01:25');

      fireEvent.click(screen.getByTestId('focus-timer-complete-sprint-btn'));
      expect(screen.getByTestId('focus-timer-sprint-streak').textContent).toContain('1');

      rerender(
        <FocusTimerMod
          initialMode="sprint"
          region="status-bar"
          data={LIVE_DATA}
          onAction={vi.fn()}
          onOpenInDock={onOpenInDock}
        />
      );
      const chip = screen.getByTestId('mod-focus-timer-statusbar');
      expect(chip.textContent).toContain('Sprint');
      fireEvent.click(chip);
      expect(onOpenInDock).toHaveBeenCalledTimes(1);
    });
  });

  describe('KiteVerseMod', () => {
    it('binds live ModRuntimeDataContext telemetry and renders dynamic studio pods', () => {
      const onAction = vi.fn();
      render(<KiteVerseMod region="right-dock" data={LIVE_DATA} onAction={onAction} />);

      expect(screen.getByTestId('mod-kite-verse')).toBeTruthy();
      expect(screen.getByTestId('kv-kpi-running').textContent).toBe('2');
      expect(screen.getByTestId('kv-kpi-attention').textContent).toBe('1');
      expect(screen.getByTestId('kv-kpi-threads').textContent).toBe('9');

      expect(screen.getByTestId('kv-zone-lab')).toBeTruthy();
      expect(screen.getByTestId('kv-pod-lab-1')).toBeTruthy();
      expect(screen.getByTestId('kv-pod-lab-2')).toBeTruthy();
      expect(screen.getByTestId('kv-pod-review-1')).toBeTruthy();
      expect(screen.getByTestId('kv-pod-lounge-1')).toBeTruthy();
      expect(screen.getByTestId('kv-pod-lounge-2')).toBeTruthy();
      expect(screen.queryByTestId('kv-standby-banner')).toBeNull();
      expect(screen.getByTestId('kv-inspector').textContent).toContain('Shell Layout Polish');

      fireEvent.click(screen.getByTestId('kv-pod-review-1'));
      expect(screen.getByTestId('kv-inspector').textContent).toContain('Review · In review #1');

      fireEvent.click(screen.getByTestId('kv-open-agents-btn'));
      expect(onAction).toHaveBeenCalledWith('panel.open:agents');

      fireEvent.click(screen.getByTestId('kv-open-diffs-btn'));
      expect(onAction).toHaveBeenCalledWith('panel.open:diffs');
    });

    it('shows calm standby diorama when agentsTotalCount is 0 and opens Agents panel', () => {
      const onAction = vi.fn();
      render(<KiteVerseMod region="right-dock" data={STANDBY_DATA} onAction={onAction} />);

      expect(screen.getByTestId('kv-standby-banner')).toBeTruthy();
      expect(screen.getByTestId('kv-standby-banner').textContent).toContain('Studio on standby');

      fireEvent.click(screen.getByTestId('kv-standby-open-agents'));
      expect(onAction).toHaveBeenCalledWith('panel.open:agents');
    });

    it('renders sidebar and status-bar projections calling onOpenInDock', () => {
      const onOpenInDock = vi.fn();
      render(
        <>
          <KiteVerseMod
            region="sidebar"
            data={LIVE_DATA}
            onAction={vi.fn()}
            onOpenInDock={onOpenInDock}
          />
          <KiteVerseMod
            region="status-bar"
            data={LIVE_DATA}
            onAction={vi.fn()}
            onOpenInDock={onOpenInDock}
          />
        </>
      );

      const sidebarCard = screen.getByTestId('mod-kite-verse-sidebar');
      expect(sidebarCard.textContent).toContain('KiteVerse');
      expect(sidebarCard.textContent).toContain('2 active');

      const statusChip = screen.getByTestId('mod-kite-verse-statusbar');
      expect(statusChip.textContent).toContain('KiteVerse · 2 active');

      fireEvent.click(sidebarCard);
      fireEvent.click(statusChip);
      expect(onOpenInDock).toHaveBeenCalledTimes(2);
    });

    it('binds diorama pods to live ModHostContext agents and asks slices and dispatches agent.focus / thread.focus on click', () => {
      const agentEvents: Array<{ agentId?: string; threadId?: string }> = [];
      const threadEvents: Array<{ threadId?: string }> = [];
      const onAgent = (ev: Event) => agentEvents.push((ev as CustomEvent).detail ?? {});
      const onThread = (ev: Event) => threadEvents.push((ev as CustomEvent).detail ?? {});
      window.addEventListener(MOD_FOCUS_AGENT_EVENT, onAgent);
      window.addEventListener(MOD_FOCUS_THREAD_EVENT, onThread);

      try {
        batchPublishModHostSlices({
          agents: [
            {
              id: 'worker-auth',
              name: 'Auth Worker',
              model: 'claude-sonnet',
              status: 'running',
              tool: 'edit_file',
              threadId: 'thread-auth',
            },
            {
              id: 'worker-idle',
              name: 'Docs Helper',
              model: 'gemini-flash',
              status: 'idle',
              threadId: 'thread-docs',
            },
          ],
          asks: [
            {
              id: 'ask-deploy',
              kind: 'approval',
              title: 'Aprobar deploy',
              threadId: 'thread-deploy',
              threadTitle: 'Release v2',
              createdAtMs: 5000,
            },
          ],
        });

        render(<KiteVerseMod region="right-dock" data={STANDBY_DATA} onAction={vi.fn()} />);

        expect(screen.queryByTestId('kv-standby-banner')).toBeNull();
        expect(screen.getByTestId('kv-kpi-running').textContent).toBe('1');
        expect(screen.getByTestId('kv-kpi-attention').textContent).toBe('1');

        // Clicking live agent pod focuses that real agent
        const runningPod = screen.getByTestId('kv-pod-agent-worker-auth');
        fireEvent.click(runningPod);
        expect(screen.getByTestId('kv-inspector').textContent).toContain('Auth Worker');
        expect(agentEvents).toEqual([
          expect.objectContaining({ agentId: 'worker-auth', threadId: 'thread-auth' }),
        ]);

        // Clicking live approval/ask pod focuses its thread
        const askPod = screen.getByTestId('kv-pod-ask-ask-deploy');
        fireEvent.click(askPod);
        expect(screen.getByTestId('kv-inspector').textContent).toContain('Aprobar deploy');
        expect(threadEvents).toEqual([expect.objectContaining({ threadId: 'thread-deploy' })]);
      } finally {
        window.removeEventListener(MOD_FOCUS_AGENT_EVENT, onAgent);
        window.removeEventListener(MOD_FOCUS_THREAD_EVENT, onThread);
      }
    });

    it('sets Centro de mando zone header count to coordinators.length while keeping thread count in metricSummary', () => {
      batchPublishModHostSlices({
        agents: [
          { id: 'coord-1', name: 'Orion', status: 'needs-you', threadId: 't-1' },
          { id: 'coord-2', name: 'Atlas', status: 'idle', threadId: 't-2' },
          { id: 'coord-3', name: 'Nova', status: 'idle', threadId: 't-3' },
          { id: 'child-1', name: 'Helper', status: 'running', parentId: 'coord-1', threadId: 't-1' },
        ],
        threads: [],
      });

      render(
        <KiteVerseMod
          region="right-dock"
          data={{ ...STANDBY_DATA, threadsTotalCount: 0 }}
          onAction={vi.fn()}
        />
      );

      const commandZone = screen.getByTestId('kv-zone-command');
      const countBadge = commandZone.querySelector('.kv-zone__count');
      expect(countBadge?.textContent).toBe('3');
      expect(commandZone.querySelectorAll('.kv-pod')).toHaveLength(3);
      expect(screen.getByTestId('kv-kpi-threads').textContent).toBe('0');

      // Clicking Command Center header shows thread count cleanly in metricSummary
      const headerBtn = commandZone.querySelector('.kv-zone__header');
      expect(headerBtn).not.toBeNull();
      fireEvent.click(headerBtn!);
      expect(screen.getByTestId('kv-inspector').textContent).toContain('0 coordinated threads');
    });

    it('switches KiteVerseMod UI labels live between en and es', () => {
      render(<KiteVerseMod region="right-dock" data={STANDBY_DATA} onAction={vi.fn()} />);

      expect(screen.getByTestId('kv-standby-banner').textContent).toContain('Studio on standby');
      expect(screen.getByTestId('kv-open-agents-btn').textContent).toContain('Open Agents');

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByTestId('kv-standby-banner').textContent).toContain('Estudio en espera');
      expect(screen.getByTestId('kv-open-agents-btn').textContent).toContain('Abrir Agentes');

      act(() => {
        setAppLocale('en');
      });

      expect(screen.getByTestId('kv-standby-banner').textContent).toContain('Studio on standby');
    });
  });
});
