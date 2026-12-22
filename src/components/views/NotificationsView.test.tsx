import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NotificationsView } from './NotificationsView';
import { resetAccountVaultStoreForTest } from '../../lib/accounts/accountVaultStore';
import * as settingsNav from '../../lib/settingsNav';

// Mock ipc invokeCommand
vi.mock('../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
}));

import { invokeCommand } from '../../lib/ipc';

describe('NotificationsView Component', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetAccountVaultStoreForTest();
  });

  it('renders clean header and empty state when there are no notifications', async () => {
    vi.mocked(invokeCommand).mockResolvedValueOnce({
      records: [],
      unreadCount: 0,
      openInputRequestCount: 0,
      authorization: 'authorized',
      preferences: {
        osNotificationsEnabled: true,
        finishSoundEnabled: true,
        inputRequestsEnabled: true,
      },
    });

    render(<NotificationsView />);

    expect(screen.getByText('Notifications')).toBeInTheDocument();
    expect(await screen.findByText('No notifications yet')).toBeInTheDocument();
    expect(screen.getByText('Notification settings…')).toBeInTheDocument();

    // Verify clutter buttons (Volume, Clear, Close) are NOT present in header
    expect(screen.queryByTitle(/sound/i)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/clear/i)).not.toBeInTheDocument();
  });

  it('renders grouped notifications matching design and triggers navigation', async () => {
    const onNavigateMode = vi.fn();
    const onOpenSettings = vi.fn();
    const user = userEvent.setup();

    const fiveDaysAgo = Date.now() - 5 * 24 * 60 * 60 * 1000 - 10 * 60 * 60 * 1000;

    vi.mocked(invokeCommand).mockResolvedValueOnce({
      records: [
        {
          id: 'notif-1',
          createdAtUnixMs: fiveDaysAgo,
          isRead: true,
          target: { source: 'codeThread', id: 'session-123' },
          kind: { kind: 'settled', outcome: 'completed' },
        },
      ],
      unreadCount: 0,
      openInputRequestCount: 0,
    });

    render(
      <NotificationsView
        onNavigateMode={onNavigateMode}
        onOpenSettings={onOpenSettings}
      />
    );

    // Header and section
    expect(await screen.findByText('Earlier')).toBeInTheDocument();
    expect(screen.getByText('Code thread')).toBeInTheDocument();
    expect(screen.getByText('Code thread closed')).toBeInTheDocument();

    // Click row navigates to code mode
    const row = screen.getByRole('button', { name: /Code thread, Code thread closed/i });
    await user.click(row);
    expect(onNavigateMode).toHaveBeenCalledWith('code');

    // Click settings triggers onOpenSettings
    const settingsBtn = screen.getByRole('button', { name: /Notification settings…/i });
    await user.click(settingsBtn);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders sticky autoSwitchConfirm card with inline model picker, auto-continue toggle, confirm and dismiss without bubbling clicks', async () => {
    const user = userEvent.setup();
    const onNavigateThread = vi.fn();
    const pendingSnapshot = {
      records: [
        {
          id: 'autoswitch_conf-1',
          createdAtUnixMs: Date.now(),
          isRead: false,
          isWaitingForInput: true,
          resolution: null,
          target: { source: 'codeThread', id: 'thread-77' },
          kind: { kind: 'autoSwitchConfirm', requestKind: 'model_mismatch' },
          title: 'Model confirmation required to switch to Work',
          body: "Switching from Personal to Work (Free). Requested model 'claude-opus-4-6' is unavailable; suggested fallback: 'gemini-2.5-flash'.",
          confirmationId: 'conf-1',
          autoSwitchConfirm: {
            confirmationId: 'conf-1',
            provider: 'agy',
            fromAccountId: 'acc-1',
            fromAccountLabel: 'Personal',
            fromEmail: 'personal@kite.local',
            toAccountId: 'acc-2',
            toAccountLabel: 'Work',
            toEmail: 'work@kite.local',
            toPlanName: 'Free',
            sourcePlanName: 'Pro',
            requestedModel: 'claude-opus-4-6',
            suggestedFallbackModel: 'gemini-2.5-flash',
            availableTargetModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
            threadId: 'thread-77',
            busySessions: [],
            reason: 'model_mismatch',
            createdAtUnixMs: Date.now() - 1000,
            expiresAtUnixMs: Date.now() + 900000,
          },
        },
      ],
      unreadCount: 1,
      openInputRequestCount: 1,
    };

    vi.mocked(invokeCommand)
      .mockResolvedValueOnce(pendingSnapshot)
      .mockResolvedValueOnce({
        success: true,
        confirmationId: 'conf-1',
        provider: 'agy',
        toAccountId: 'acc-2',
        toAccountLabel: 'Work',
        appliedModel: 'gemini-2.5-pro',
        modelAdjusted: true,
        resumedThreadId: 'thread-77',
      })
      .mockResolvedValueOnce({
        records: [],
        unreadCount: 0,
        openInputRequestCount: 0,
      });

    render(<NotificationsView onNavigateThread={onNavigateThread} />);

    expect(await screen.findByRole('heading', { name: /Needs you/i })).toBeInTheDocument();
    expect(screen.getByText(/Personal/i)).toBeInTheDocument();
    expect(screen.getByText(/Free/i)).toBeInTheDocument();

    const modelSelect = screen.getByRole('combobox', { name: /Target model/i });
    expect(modelSelect).toHaveTextContent('gemini-2.5-flash');

    await user.click(modelSelect);
    await user.click(screen.getByRole('option', { name: /gemini-2\.5-pro/i }));
    expect(modelSelect).toHaveTextContent('gemini-2.5-pro');

    const autoResumeToggle = screen.getByRole('checkbox', { name: /Auto-resume turn/i });
    expect(autoResumeToggle).toBeChecked();
    await user.click(autoResumeToggle);
    expect(autoResumeToggle).not.toBeChecked();

    const confirmBtn = screen.getByRole('button', { name: /Confirm switch/i });
    await user.click(confirmBtn);

    expect(onNavigateThread).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('confirm_pending_auto_switch', {
        confirmationId: 'conf-1',
        selectedModelId: 'gemini-2.5-pro',
        autoResumeTurn: false,
      });
    });
  });

  it('supports dismissing autoSwitchConfirm and surfacing PROVIDER_BUSY residual process cleanup', async () => {
    const user = userEvent.setup();
    const busySnapshot = {
      records: [
        {
          id: 'autoswitch_conf-2',
          createdAtUnixMs: Date.now(),
          isRead: false,
          isWaitingForInput: true,
          resolution: null,
          target: { source: 'accountVault', id: 'agy' },
          kind: { kind: 'autoSwitchConfirm', requestKind: 'busy_terminals_ask' },
          title: 'Confirm switch to Work (1 busy terminal)',
          body: 'Switching from Personal to Work. 1 active terminal session may be interrupted.',
          confirmationId: 'conf-2',
          autoSwitchConfirm: {
            confirmationId: 'conf-2',
            provider: 'agy',
            fromAccountLabel: 'Personal',
            toAccountId: 'acc-2',
            toAccountLabel: 'Work',
            availableTargetModels: [],
            busySessions: [
              {
                sessionId: 'sid-1',
                engine: 'agy',
                cwd: 'C:\\repo',
                busy: true,
                reasons: ['streaming'],
                presentationLive: true,
              },
            ],
            reason: 'busy_terminals_ask',
            createdAtUnixMs: Date.now() - 1000,
            expiresAtUnixMs: Date.now() + 900000,
          },
        },
      ],
      unreadCount: 1,
      openInputRequestCount: 1,
    };

    vi.mocked(invokeCommand)
      .mockResolvedValueOnce(busySnapshot)
      .mockResolvedValueOnce({
        success: false,
        confirmationId: 'conf-2',
        code: 'PROVIDER_BUSY',
        error: 'Quedaron procesos residuales de Antigravity.',
        providerBusyKind: 'residual_only',
        canCloseProcesses: true,
        residualProcessCount: 2,
      })
      .mockResolvedValueOnce({
        success: true,
        dismissed: true,
        confirmationId: 'conf-2',
      })
      .mockResolvedValueOnce({
        records: [],
        unreadCount: 0,
        openInputRequestCount: 0,
      });

    render(<NotificationsView />);
    await screen.findByRole('button', { name: /Confirm switch/i });
    expect(screen.getByText(/1 active terminal ·/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Confirm switch/i }));
    expect(await screen.findByText(/procesos residuales/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Close Antigravity processes/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Dismiss/i }));
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('dismiss_pending_auto_switch', {
        confirmationId: 'conf-2',
      });
    });
  });

  it('opens Settings -> Quotas when clicking a modelQuotaExhausted notification', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(settingsNav, 'openSettingsTab').mockImplementation(() => {});
    const onClose = vi.fn();
    const quotaSnap = {
      records: [
        {
          id: 'quota_antigravity:Gemini 4 Argon:2026-11-22T05:16:50Z',
          createdAtUnixMs: Date.now(),
          isRead: false,
          isWaitingForInput: false,
          target: { source: 'accountVault', id: 'antigravity' },
          kind: { kind: 'modelQuotaExhausted', requestKind: 'antigravity' },
          title: 'Cuota agotada: Gemini 4 Argon (Gemini 4 Argon Weekly Limit)',
          body: 'Antigravity llegó al 0% en «Gemini 4 Argon».',
        },
      ],
      unreadCount: 1,
      openInputRequestCount: 0,
    };

    vi.mocked(invokeCommand)
      .mockResolvedValueOnce(quotaSnap)
      .mockResolvedValueOnce({ ...quotaSnap, unreadCount: 0 });

    render(<NotificationsView onClose={onClose} />);
    const row = await screen.findByRole('button', { name: /Cuota agotada: Gemini 4 Argon/i });
    await user.click(row);

    expect(openSpy).toHaveBeenCalledWith('quotas', 'antigravity');
    expect(onClose).toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('opens Campaigns when clicking a campaignQuotaPaused notification', async () => {
    const user = userEvent.setup();
    const onOpenCampaigns = vi.fn();
    const onClose = vi.fn();
    const campSnap = {
      records: [
        {
          id: 'campaign_quota_camp-1',
          createdAtUnixMs: Date.now(),
          isRead: false,
          isWaitingForInput: true,
          target: { source: 'campaigns', id: 'camp-1' },
          kind: { kind: 'campaignQuotaPaused', requestKind: 'paused' },
          title: 'Campaign paused at 20% quota cap: Nightly',
          body: 'Evolution campaign paused automatically.',
        },
      ],
      unreadCount: 1,
      openInputRequestCount: 1,
    };

    vi.mocked(invokeCommand)
      .mockResolvedValueOnce(campSnap)
      .mockResolvedValueOnce({ ...campSnap, unreadCount: 0 });

    render(<NotificationsView onOpenCampaigns={onOpenCampaigns} onClose={onClose} />);
    const row = await screen.findByRole('button', { name: /Campaign paused at 20% quota cap/i });
    await user.click(row);

    expect(onOpenCampaigns).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('portals AppNotificationsPopover to document.body without nested scrim/arrow overlap or Tier 3 section boxes', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const visualLangCss = fs.readFileSync('src/visual-language.css', 'utf8');
    const notifCss = fs.readFileSync('src/components/views/notifications.css', 'utf8');

    // Section eyebrow headers must not receive Tier 3 card box styling
    expect(visualLangCss).not.toMatch(/\.notification-center__section\s*,[\s\S]{0,600}--glass-elevated-bg/);
    // No overlapping rotated arrow pseudo-element creating a duplicate blurred seam
    expect(notifCss).not.toContain('.notification-center::before');
    expect(visualLangCss).not.toContain('.notification-center::before');

    const { AppNotificationsPopover } = await import('../app/AppNotificationsPopover');
    const host = document.createElement('div');
    document.body.appendChild(host);
    try {
      render(
        <AppNotificationsPopover
          isOpen={true}
          anchor={new DOMRect(900, 10, 28, 28)}
          notifSnapshot={{
            schemaVersion: 1,
            revision: 1,
            records: [],
            unreadCount: 0,
            openInputRequestCount: 0,
            authorization: 'authorized',
            preferences: {
              schemaVersion: 1,
              osNotificationsEnabled: true,
              finishSoundEnabled: true,
              inputRequestsEnabled: true,
            },
            archiveReadOnly: false,
            openRecordId: null,
          }}
          onClose={vi.fn()}
          setSelectedAgentId={vi.fn()}
          setSelectedThreadId={vi.fn()}
          setWorkMode={vi.fn()}
          setSettingsOpen={vi.fn()}
        />,
        { container: host },
      );

      const dialog = await screen.findByRole('dialog', { name: /Notifications/i });
      expect(dialog.parentElement).toBe(document.body);
      expect(host.querySelector('.notification-popover-overlay')).toBeNull();
      expect(dialog.classList.contains('notification-center')).toBe(true);
      expect(dialog.querySelector('.notification-center__icon-badge')).not.toBeNull();
    } finally {
      host.remove();
    }
  });

  it('displays characteristic agent/terminal names and skips internal polling when externalSnapshot is provided', async () => {
    const user = userEvent.setup();
    const onNavigateThread = vi.fn();
    const onNavigateTerminal = vi.fn();
    const externalSnapshot = {
      schemaVersion: 2,
      revision: 4,
      records: [
        {
          id: 'agent-done-1',
          createdAtUnixMs: Date.now(),
          isRead: true,
          profileId: 'agent-chip',
          target: { source: 'agentChat', id: 'at-10' },
          kind: { kind: 'settled', outcome: 'completed' },
        },
        {
          id: 'term-done-1',
          createdAtUnixMs: Date.now(),
          isRead: true,
          actorName: 'Orion · Codex',
          body: 'All checks passed',
          workspaceId: 'ws-kite',
          target: { source: 'terminal', id: 'sess-55' },
          kind: { kind: 'settled', outcome: 'completed' },
        },
      ],
      unreadCount: 0,
      openInputRequestCount: 0,
      authorization: 'authorized',
      preferences: {
        schemaVersion: 2,
        osNotificationsEnabled: true,
        finishSoundEnabled: true,
        inputRequestsEnabled: true,
      },
      archiveReadOnly: false,
      openRecordId: null,
    };

    render(
      <NotificationsView
        externalSnapshot={externalSnapshot}
        agents={[{ id: 'agent-chip', name: 'Chip Worker' }]}
        threads={[{ id: 'at-10', title: 'Refactor auth' }]}
        onNavigateThread={onNavigateThread}
        onNavigateTerminal={onNavigateTerminal}
      />
    );

    expect(screen.getByText('Chip Worker')).toBeInTheDocument();
    expect(screen.getByText('Finished · Refactor auth')).toBeInTheDocument();
    expect(screen.getByText('Orion · Codex')).toBeInTheDocument();
    expect(screen.getByText('All checks passed')).toBeInTheDocument();
    expect(invokeCommand).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /Chip Worker, Finished · Refactor auth/i }));
    expect(onNavigateThread).toHaveBeenCalledWith('at-10', 'agent-chip');

    await user.click(screen.getByRole('button', { name: /Orion · Codex, All checks passed/i }));
    expect(onNavigateTerminal).toHaveBeenCalledWith('sess-55', 'ws-kite');
  });

  it('routes AppNotificationsPopover clicks across agentChat, codeThread (chat), and terminal targets', async () => {
    const user = userEvent.setup();
    const { AppNotificationsPopover } = await import('../app/AppNotificationsPopover');
    const setSelectedWorkspaceId = vi.fn();
    const setSelectedAgentId = vi.fn();
    const setSelectedAgentThreadId = vi.fn();
    const setSelectedThreadId = vi.fn();
    const setAgentViewMode = vi.fn();
    const setWorkMode = vi.fn();
    const setSettingsOpen = vi.fn();
    const setRoutinesOpen = vi.fn();
    const onClose = vi.fn();
    const focusEvents: CustomEvent[] = [];
    const onFocusTerm = (e: Event) => focusEvents.push(e as CustomEvent);
    window.addEventListener('kite:focus-terminal-session', onFocusTerm);

    const host = document.createElement('div');
    document.body.appendChild(host);
    try {
      render(
        <AppNotificationsPopover
          isOpen={true}
          anchor={new DOMRect(900, 10, 28, 28)}
          agents={[{ id: 'agent-chip', name: 'Chip Worker' }]}
          threads={[{ id: 'chat-t1', title: 'Build notifications' }]}
          notifSnapshot={{
            schemaVersion: 2,
            revision: 1,
            records: [
              {
                id: 'n-agent',
                createdAtUnixMs: Date.now(),
                isRead: true,
                profileId: 'agent-chip',
                threadTitle: 'Audit IPC',
                target: { source: 'agentChat', id: 'agent-t1' },
                kind: { kind: 'settled', outcome: 'completed' },
              },
              {
                id: 'n-chat',
                createdAtUnixMs: Date.now(),
                isRead: true,
                target: { source: 'codeThread', id: 'chat-t1' },
                kind: { kind: 'settled', outcome: 'completed' },
              },
              {
                id: 'n-term',
                createdAtUnixMs: Date.now(),
                isRead: true,
                actorName: 'Orion · Codex',
                workspaceId: 'ws-alpha',
                body: 'Finished build',
                target: { source: 'terminal', id: 'term-9' },
                kind: { kind: 'settled', outcome: 'completed' },
              },
            ],
            unreadCount: 0,
            openInputRequestCount: 0,
            authorization: 'authorized',
            preferences: {
              schemaVersion: 2,
              osNotificationsEnabled: true,
              finishSoundEnabled: true,
              inputRequestsEnabled: true,
            },
            archiveReadOnly: false,
            openRecordId: null,
          }}
          onClose={onClose}
          setSelectedWorkspaceId={setSelectedWorkspaceId}
          setSelectedAgentId={setSelectedAgentId}
          setSelectedAgentThreadId={setSelectedAgentThreadId}
          setSelectedThreadId={setSelectedThreadId}
          setAgentViewMode={setAgentViewMode}
          setWorkMode={setWorkMode}
          setSettingsOpen={setSettingsOpen}
          setRoutinesOpen={setRoutinesOpen}
        />,
        { container: host }
      );

      await user.click(screen.getByRole('button', { name: /Chip Worker, Finished · Audit IPC/i }));
      expect(setSelectedAgentId).toHaveBeenCalledWith('agent-chip');
      expect(setAgentViewMode).toHaveBeenCalledWith('chats');
      expect(setSelectedAgentThreadId).toHaveBeenCalledWith('agent-t1');
      expect(setWorkMode).toHaveBeenCalledWith('agent');
      expect(setSettingsOpen).toHaveBeenCalledWith(false);
      expect(setRoutinesOpen).toHaveBeenCalledWith(false);

      await user.click(screen.getByRole('button', { name: /Build notifications, finished/i }));
      expect(setSelectedThreadId).toHaveBeenCalledWith('chat-t1');
      expect(setWorkMode).toHaveBeenCalledWith('chat');

      await user.click(screen.getByRole('button', { name: /Orion · Codex, Finished build/i }));
      expect(setSelectedWorkspaceId).toHaveBeenCalledWith('ws-alpha');
      expect(setWorkMode).toHaveBeenCalledWith('code');
      expect(focusEvents).toHaveLength(1);
      expect(focusEvents[0].detail).toEqual({ sessionId: 'term-9', workspaceId: 'ws-alpha' });
      const dialog = screen.getByRole('dialog', { name: /Notifications/i });
      expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
    } finally {
      window.removeEventListener('kite:focus-terminal-session', onFocusTerm);
      host.remove();
    }
  });

  it('filters notifications by All, Unread, and Needs you tabs with tailored empty states', async () => {
    const user = userEvent.setup();
    const mixedSnapshot = {
      schemaVersion: 2,
      revision: 1,
      records: [
        {
          id: 'rec-read-1',
          createdAtUnixMs: Date.now(),
          isRead: true,
          actorName: 'Atlas · Codex',
          body: 'Finished lint pass',
          target: { source: 'codeThread', id: 't-1' },
          kind: { kind: 'settled', outcome: 'completed' },
        },
        {
          id: 'rec-unread-1',
          createdAtUnixMs: Date.now(),
          isRead: false,
          actorName: 'Orion · Codex',
          body: 'Build completed',
          target: { source: 'codeThread', id: 't-2' },
          kind: { kind: 'settled', outcome: 'completed' },
        },
      ],
      unreadCount: 1,
      openInputRequestCount: 0,
      authorization: 'authorized',
      preferences: {
        schemaVersion: 2,
        osNotificationsEnabled: true,
        finishSoundEnabled: true,
        inputRequestsEnabled: true,
      },
      archiveReadOnly: false,
      openRecordId: null,
    };

    render(<NotificationsView externalSnapshot={mixedSnapshot} />);

    const tablist = screen.getByRole('tablist', { name: /Notification filters/i });
    expect(tablist).toBeInTheDocument();

    const allTab = screen.getByRole('tab', { name: /All\s*2/i });
    const unreadTab = screen.getByRole('tab', { name: /Unread\s*1/i });
    const needsYouTab = screen.getByRole('tab', { name: /Needs you\s*0/i });

    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Atlas · Codex')).toBeInTheDocument();
    expect(screen.getByText('Orion · Codex')).toBeInTheDocument();

    // Switch to Unread: only unread item visible
    await user.click(unreadTab);
    expect(unreadTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('Atlas · Codex')).not.toBeInTheDocument();
    expect(screen.getByText('Orion · Codex')).toBeInTheDocument();

    // Switch to Needs you: calm empty state
    await user.click(needsYouTab);
    expect(needsYouTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Nothing waiting for you')).toBeInTheDocument();

    // Mark all read while on Unread tab shows unread empty state
    await user.click(unreadTab);
    vi.mocked(invokeCommand).mockResolvedValueOnce({
      ...mixedSnapshot,
      records: mixedSnapshot.records.map((r) => ({ ...r, isRead: true })),
      unreadCount: 0,
    });
    await user.click(screen.getByRole('button', { name: /Mark all read/i }));
    expect(await screen.findByText('No unread notifications')).toBeInTheDocument();

    // Switch back to All: both items still accessible
    await user.click(allTab);
    expect(screen.getByText('Atlas · Codex')).toBeInTheDocument();
    expect(screen.getByText('Orion · Codex')).toBeInTheDocument();
  });

  it('locks .notification-center to strict fixed dimensions across all tabs and empty states', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const popoverCss = fs.readFileSync('src/components/views/notifications-popover.css', 'utf8');
    const popoverTsx = fs.readFileSync('src/components/app/AppNotificationsPopover.tsx', 'utf8');

    const rootRule = popoverCss.match(/\.notification-center\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    expect(rootRule).toContain('width: 392px;');
    expect(rootRule).toContain('max-width: calc(100vw - 24px);');
    expect(rootRule).toContain('height: min(500px, calc(100vh - 72px));');
    expect(rootRule).toContain('min-height: min(500px, calc(100vh - 72px));');
    expect(rootRule).toContain('max-height: min(500px, calc(100vh - 72px));');
    expect(rootRule).toContain('overflow: hidden;');

    const contentRule = popoverCss.match(/\.notification-center__content\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    expect(contentRule).toContain('flex: 1 1 auto;');
    expect(contentRule).toContain('height: 100%;');
    expect(contentRule).toContain('min-height: 0;');

    const bodyRule = popoverCss.match(/\.notification-center__body\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    expect(bodyRule).toContain('flex: 1 1 auto;');
    expect(bodyRule).toContain('min-height: 0;');
    expect(bodyRule).toContain('overflow-y: auto;');

    const listRule = popoverCss.match(/\.notification-center__list\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    expect(listRule).toContain('flex: 1 1 auto;');
    expect(listRule).toContain('min-height: 0;');
    expect(listRule).toContain('overflow-y: auto;');

    const emptyRule = popoverCss.match(/\.notification-center__empty\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    expect(emptyRule).toContain('flex: 1 1 auto;');
    expect(emptyRule).toContain('height: 100%;');
    expect(emptyRule).toContain('justify-content: center;');
    expect(emptyRule).toContain('align-items: center;');

    expect(popoverTsx).not.toContain('maxHeight');
  });
});
