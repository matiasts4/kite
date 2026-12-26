import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../../lib/i18n';
import { AgentCockpitPanel } from './AgentCockpitPanel';
import { SidebarAgentRow } from './SidebarAgentRow';

afterEach(() => {
  resetAppLocaleForTests('en');
  vi.useRealTimers();
});

describe('AgentCockpitPanel', () => {
  it('merges Needs You items in priority order and deduplicates matching approvalRequestId', () => {
    render(
      <AgentCockpitPanel
        agentId="agent-1"
        agentName="Release Guide"
        liveApprovals={[
          {
            id: 'live-1',
            title: 'Run release script',
            approvalRequestId: 'req-7',
            threadId: 'thread-1',
            riskLevel: 'high',
          },
        ]}
        pendingWrites={[
          {
            id: 'write-dup',
            title: 'Duplicate write',
            approvalRequestId: 'req-7',
          },
          {
            id: 'write-1',
            title: 'Update style guide',
            targetKind: 'skill',
          },
        ]}
        workItems={[
          {
            id: 'work-dup',
            title: 'Duplicate work item',
            approvalRequestId: 'req-7',
          },
          {
            id: 'work-1',
            title: 'Choose deploy window',
            threadId: 'thread-1',
          },
        ]}
        workItemsList={[
          { id: 'row-1', title: 'Audit bundle size', statusLabel: 'Working' },
        ]}
      />,
    );

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0].textContent).toContain('Run release script');
    expect(options[1].textContent).toContain('Update style guide');
    expect(options[2].textContent).toContain('Choose deploy window');
    expect(screen.queryByText('Duplicate write')).toBeNull();
    expect(screen.queryByText('Duplicate work item')).toBeNull();
    expect(screen.getByRole('button', { name: /Audit bundle size/i })).toBeTruthy();
  });

  it('steps Needs You selection via Alt+Meta+ArrowDown/Up and dispatches approve & reply', () => {
    const onNeedsYouReply = vi.fn();
    render(
      <AgentCockpitPanel
        agentId="agent-1"
        agentName="Atlas"
        liveApprovals={[{ id: 'live-1', title: 'Approve command', approvalRequestId: 'req-1' }]}
        workItems={[{ id: 'work-1', title: 'Confirm branch', threadId: 't-1' }]}
        onNeedsYouReply={onNeedsYouReply}
      />,
    );

    const panel = screen.getByLabelText('Atlas cockpit');
    const options = screen.getAllByRole('option');
    expect(options[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(panel, { key: 'ArrowDown', altKey: true, metaKey: true });
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(panel, { key: 'ArrowUp', altKey: true, metaKey: true });
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onNeedsYouReply).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: 'live-1',
        action: 'approve',
        approvalRequestId: 'req-1',
      }),
    );

    const replyInput = screen.getByLabelText('Reply to Confirm branch');
    fireEvent.change(replyInput, { target: { value: '  main  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(onNeedsYouReply).toHaveBeenLastCalledWith(
      expect.objectContaining({
        itemId: 'work-1',
        action: 'reply',
        text: 'main',
      }),
    );
    expect((replyInput as HTMLInputElement).value).toBe('');
  });

  it('collapses empty Upcoming and Proposals sections by default and preserves Argos/Voice/E-STOP/Trust hooks', () => {
    const onStartVoiceCall = vi.fn();
    const onEmergencyStop = vi.fn();
    const onPromote = vi.fn();
    const onDecline = vi.fn();

    render(
      <AgentCockpitPanel
        agentId="argos"
        agentName="Argos"
        isArgosPrimary
        trustLadder={{ tierLabel: 'Tier 2', canPromote: true, onPromote, onDecline }}
        onStartVoiceCall={onStartVoiceCall}
        onEmergencyStop={onEmergencyStop}
      />,
    );

    const upcomingBtn = screen.getByRole('button', { name: /Upcoming/i });
    const proposalsBtn = screen.getByRole('button', { name: /Proposals/i });
    expect(upcomingBtn.getAttribute('aria-expanded')).toBe('false');
    expect(proposalsBtn.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(upcomingBtn);
    expect(upcomingBtn.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Call Argos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Emergency stop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Promote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    expect(onStartVoiceCall).toHaveBeenCalledTimes(1);
    expect(onEmergencyStop).toHaveBeenCalledTimes(1);
    expect(onPromote).toHaveBeenCalledTimes(1);
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it('drills into Settings subpages in place with breadcrumbs and Escape return', () => {
    render(
      <AgentCockpitPanel
        agentId="agent-1"
        agentName="Atlas"
        renderSettingsSubpage={(subpage) => <div>Mounted subpage: {subpage}</div>}
      />,
    );

    const panel = screen.getByLabelText('Atlas cockpit');
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(screen.getByLabelText('Settings breadcrumb').textContent).toContain('Atlas');
    expect(screen.getByLabelText('Settings breadcrumb').textContent).toContain('Settings');

    fireEvent.click(screen.getByRole('button', { name: /Autonomy & Trust/i }));
    expect(screen.getByText('Mounted subpage: autonomy')).toBeTruthy();
    expect(screen.getByLabelText('Settings breadcrumb').textContent).toContain(
      'Autonomy & Trust',
    );

    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByText('Mounted subpage: autonomy')).toBeNull();
    expect(screen.getByRole('button', { name: /Autonomy & Trust/i })).toBeTruthy();

    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.getByLabelText('Needs You')).toBeTruthy();
  });

  it('pins live approvals first without folding while capping non-approval rows at 5 with Show more toggle', () => {
    render(
      <AgentCockpitPanel
        agentId="agent-1"
        agentName="Atlas"
        liveApprovals={[
          { id: 'live-1', title: 'Live Approval 1', approvalRequestId: 'r-1' },
          { id: 'live-2', title: 'Live Approval 2', approvalRequestId: 'r-2' },
        ]}
        pendingWrites={[
          { id: 'w-1', title: 'Pending Write 1' },
          { id: 'w-2', title: 'Pending Write 2' },
        ]}
        workItems={[
          { id: 'item-1', title: 'Work Item 1' },
          { id: 'item-2', title: 'Work Item 2' },
          { id: 'item-3', title: 'Work Item 3' },
          { id: 'item-4', title: 'Work Item 4' },
          { id: 'item-5', title: 'Work Item 5' },
        ]}
      />,
    );

    // 2 live approvals (never folded) + 5 non-approval rows = 7 visible options
    const initialOptions = screen.getAllByRole('option');
    expect(initialOptions).toHaveLength(7);
    expect(initialOptions[0].textContent).toContain('Live Approval 1');
    expect(initialOptions[1].textContent).toContain('Live Approval 2');

    const expandBtn = screen.getByTestId('ck-needs-you-expand');
    expect(expandBtn.textContent).toContain('Show 2 more');

    fireEvent.click(expandBtn);
    expect(screen.getAllByRole('option')).toHaveLength(9);

    const collapseBtn = screen.getByTestId('ck-needs-you-collapse');
    fireEvent.click(collapseBtn);
    expect(screen.getAllByRole('option')).toHaveLength(7);
  });

  it('renders snooze presets, close guard force-override banner, and active links/PR watches status strip', () => {
    const onSnoozeWorkItem = vi.fn();
    const onCloseWorkItem = vi.fn();
    const onForceCloseWorkItem = vi.fn();
    const onCancelForceClose = vi.fn();
    const onPausePrWatch = vi.fn();

    render(
      <AgentCockpitPanel
        agentId="agent-1"
        agentName="Atlas"
        workItems={[{ id: 'item-1', title: 'Review PR #42' }]}
        cockpitSummary={{
          agentId: 'agent-1',
          needsYouCount: 1,
          liveApprovalCount: 0,
          pendingWritesCount: 0,
          openItemsCount: 1,
          snoozedCount: 0,
          staleCount: 0,
          workingCount: 0,
          waitingCount: 0,
          plannedCount: 0,
          doneCount: 0,
          upcomingCount: 0,
          activeWorkLinksCount: 2,
          prWatchCount: 1,
        }}
        prWatches={[
          {
            id: 'pw-1',
            agentId: 'agent-1',
            prSubject: 'feat/cockpit-v2 (#42)',
            prUrl: 'https://github.com/org/repo/pull/42',
            state: 'active',
            ciConflictCycles: 0,
            commentOnlyWakes: 1,
            lastActivityUnixMs: 1000,
            updatedAtUnixMs: 1000,
          },
        ]}
        closeGuardPrompt={{
          itemId: 'item-1',
          title: 'Review PR #42',
          message: 'item_has_open_work: active PR watch attached',
        }}
        onSnoozeWorkItem={onSnoozeWorkItem}
        onCloseWorkItem={onCloseWorkItem}
        onForceCloseWorkItem={onForceCloseWorkItem}
        onCancelForceClose={onCancelForceClose}
        onPausePrWatch={onPausePrWatch}
      />,
    );

    expect(screen.getByTestId('ck-active-work-links-chip').textContent).toContain('2 active links');
    expect(screen.getByTestId('ck-pr-watch-count-chip').textContent).toContain('1 PR watch');

    fireEvent.click(screen.getByRole('button', { name: 'Pause watch for feat/cockpit-v2 (#42)' }));
    expect(onPausePrWatch).toHaveBeenCalledWith('pw-1');

    fireEvent.click(screen.getByRole('button', { name: 'Snooze Review PR #42 Tomorrow' }));
    expect(onSnoozeWorkItem).toHaveBeenCalledWith('item-1', 'tomorrow');

    fireEvent.click(screen.getByRole('button', { name: 'Mark Review PR #42 done' }));
    expect(onCloseWorkItem).toHaveBeenCalledWith('item-1');

    const banner = screen.getByTestId('ck-close-guard-banner');
    expect(banner.textContent).toContain('item_has_open_work');
    const forceBtn = screen.getByRole('button', { name: 'Force close' }) as HTMLButtonElement;
    expect(forceBtn.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Force close reason'), {
      target: { value: 'Superseded by PR #43' },
    });
    expect(forceBtn.disabled).toBe(false);
    fireEvent.click(forceBtn);
    expect(onForceCloseWorkItem).toHaveBeenCalledWith('item-1', 'Superseded by PR #43');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancelForceClose).toHaveBeenCalledTimes(1);
  });

  it('suppresses duplicate cockpit header when embedded and localizes labels in Spanish', () => {
    const { container } = render(
      <AgentCockpitPanel
        embedded
        agentId="agent-1"
        agentName="Atlas"
        workItems={[{ id: 'item-1', title: 'Revisar deploy' }]}
        cockpitSummary={{
          agentId: 'agent-1',
          needsYouCount: 1,
          liveApprovalCount: 0,
          pendingWritesCount: 0,
          openItemsCount: 1,
          snoozedCount: 0,
          staleCount: 0,
          workingCount: 0,
          waitingCount: 0,
          plannedCount: 0,
          doneCount: 0,
          upcomingCount: 0,
          activeWorkLinksCount: 1,
          prWatchCount: 2,
        }}
      />,
    );

    expect(container.querySelector('.ck-header')).toBeNull();
    expect(container.querySelector('.ck-panel--embedded')).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByLabelText('Panel de Atlas')).toBeInTheDocument();
    expect(screen.getByText('Requiere tu atención')).toBeInTheDocument();
    expect(screen.getByText('Trabajo')).toBeInTheDocument();
    expect(screen.getByText('Sin elementos de trabajo activos.')).toBeInTheDocument();
    expect(screen.getByTestId('ck-active-work-links-chip')).toHaveTextContent('1 enlace activo');
    expect(screen.getByTestId('ck-pr-watch-count-chip')).toHaveTextContent('2 seguimientos de PR');
  });
});

describe('SidebarAgentRow', () => {
  it('keeps healthy rows unmarked, disables idle gaze tracking, and shows exception indicators', () => {
    const { container, rerender } = render(
      <SidebarAgentRow
        agentId="a-1"
        name="Atlas"
        summary="Idle and ready"
        status="healthy"
      />,
    );

    expect(container.querySelector('[data-status-indicator]')).toBeNull();
    expect(
      container.querySelector('[data-gaze-tracking]')?.getAttribute('data-gaze-tracking'),
    ).toBe('false');

    rerender(
      <SidebarAgentRow
        agentId="a-1"
        name="Atlas"
        summary="Waiting for approval"
        status="needs_you"
        needsYouCount={2}
      />,
    );
    expect(
      container.querySelector('[data-status-indicator]')?.getAttribute('data-status-indicator'),
    ).toBe('needs_you');
    expect(screen.getByText('2')).toBeTruthy();

    rerender(
      <SidebarAgentRow
        agentId="a-1"
        name="Atlas"
        summary="Paused at quota limit"
        status="usage_limit_paused"
      />,
    );
    expect(
      container.querySelector('[data-status-indicator]')?.getAttribute('data-status-indicator'),
    ).toBe('usage_limit_paused');
  });

  it('shows delayed hover summary card and dismisses on leave, Escape, and scroll', () => {
    vi.useFakeTimers();
    const { container } = render(
      <SidebarAgentRow
        agentId="a-1"
        name="Atlas"
        summary="Reviewing release checks"
        status="running"
        needsYouCount={1}
        activeModel="gemini-2.5-pro"
        lastActivityLabel="2m ago"
        hoverDelayMs={350}
      />,
    );

    const row = container.querySelector('.ck-agent-row') as HTMLElement;
    fireEvent.mouseEnter(row);
    act(() => {
      vi.advanceTimersByTime(349);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toContain('gemini-2.5-pro');
    expect(tooltip.textContent).toContain('Reviewing release checks');
    expect(row.contains(tooltip)).toBe(false);
    expect(tooltip.parentElement).toBe(document.body);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(row);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.scroll(window);
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(row);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.mouseLeave(row);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
