// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import decisionsInboxManifest from '../../../../template-packs/mods/decisions-inbox/mod.json';
import {
  getShared,
  resetExtensionSharedBusForTests,
  setShared,
} from '../../../lib/extensions/extensionSharedBus';
import {
  deriveLegacyModRuntimeData,
  publishModHostSlice,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import {
  MOD_INSERT_PROMPT_EVENT,
  MOD_OVERLAY_OPEN_EVENT,
  MOD_RESOLVE_APPROVAL_EVENT,
} from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModAskItem } from '../../../lib/mods/modTypes';
import { DecisionsInboxMod } from './DecisionsInboxMod';
import {
  DECISIONS_INBOX_COUNTS_BUS_KEY,
  DECISIONS_INBOX_FINDINGS_BUS_KEY,
  GIT_WORKBENCH_PR_SUMMARY_BUS_KEY,
  resetDecisionsInboxStoreForTests,
  type DecisionsInboxCounts,
} from './decisionsInboxStore';

const SAMPLE_ASKS: ModAskItem[] = [
  {
    id: 'ask-approve-1',
    kind: 'approval',
    title: 'Run pnpm verify:gate',
    summary: 'Recommendation: Approve\nRationale: Read-only verification command.',
    threadId: 'thread-alpha',
    threadTitle: 'Refactor Inbox',
    createdAtMs: Date.now() - 120_000,
  },
  {
    id: 'ask-question-2',
    kind: 'show-question',
    title: 'Pick rollout strategy',
    summary: 'Rationale: Needs operator call.\n1. Canary first (Recommended)\n2. Direct release',
    threadId: 'thread-beta',
    createdAtMs: Date.now() - 60_000,
  },
];

function makeModProps(
  region: ModRendererProps['region'],
  slot: ModRendererProps['slot']
): ModRendererProps {
  return {
    manifest: decisionsInboxManifest as unknown as ModRendererProps['manifest'],
    data: deriveLegacyModRuntimeData(),
    onAction: vi.fn(),
    region,
    slot,
  };
}

describe('DecisionsInboxMod', () => {
  beforeEach(() => {
    resetModHostStoreForTests();
    resetExtensionSharedBusForTests();
    resetDecisionsInboxStoreForTests();
  });

  afterEach(() => {
    cleanup();
  });

  it('self-collapses sidebar.top-bar, titlebar.pill, and status-bar to null when 0 urgent items exist', () => {
    const topbar = render(
      <DecisionsInboxMod {...makeModProps('sidebar', 'sidebar.top-bar')} />
    );
    expect(topbar.container.innerHTML).toBe('');
    topbar.unmount();

    const pill = render(
      <DecisionsInboxMod {...makeModProps('status-bar', 'titlebar.pill')} />
    );
    expect(pill.container.innerHTML).toBe('');
    pill.unmount();

    const statusBar = render(
      <DecisionsInboxMod {...makeModProps('status-bar', 'status-bar')} />
    );
    expect(statusBar.container.innerHTML).toBe('');
  });

  it('renders sidebar.top-bar alert strip, titlebar.pill, and status-bar chip when asks exist and dispatches actions', () => {
    publishModHostSlice('asks', [SAMPLE_ASKS[0]]);

    const resolvedEvents: unknown[] = [];
    const overlayEvents: unknown[] = [];
    const onResolve = (e: Event) => resolvedEvents.push((e as CustomEvent).detail);
    const onOverlay = (e: Event) => overlayEvents.push((e as CustomEvent).detail);
    window.addEventListener(MOD_RESOLVE_APPROVAL_EVENT, onResolve);
    window.addEventListener(MOD_OVERLAY_OPEN_EVENT, onOverlay);

    try {
      const topbar = render(
        <DecisionsInboxMod {...makeModProps('sidebar', 'sidebar.top-bar')} />
      );
      expect(screen.getByTestId('decisions-inbox-topbar')).toBeTruthy();
      fireEvent.click(screen.getByTestId('decisions-topbar-approve-first'));
      expect(resolvedEvents).toHaveLength(1);
      expect(resolvedEvents[0]).toMatchObject({
        approvalId: 'ask-approve-1',
        decision: 'approve',
      });

      fireEvent.click(screen.getByTestId('decisions-topbar-open'));
      expect(overlayEvents).toHaveLength(1);
      expect(overlayEvents[0]).toMatchObject({
        modId: 'decisions-inbox',
        kind: 'popup',
      });
      topbar.unmount();

      const pillView = render(
        <DecisionsInboxMod {...makeModProps('status-bar', 'titlebar.pill')} />
      );
      const pill = screen.getByTestId('decisions-inbox-pill');
      expect(pill.textContent).toContain('1');
      fireEvent.click(pill);
      expect(overlayEvents).toHaveLength(2);
      pillView.unmount();

      render(
        <DecisionsInboxMod {...makeModProps('status-bar', 'status-bar')} />
      );
      const statusChip = screen.getByTestId('decisions-inbox-statusbar');
      expect(statusChip.textContent).toContain('1 decision');
      fireEvent.click(statusChip);
      expect(overlayEvents).toHaveLength(3);
    } finally {
      window.removeEventListener(MOD_RESOLVE_APPROVAL_EVENT, onResolve);
      window.removeEventListener(MOD_OVERLAY_OPEN_EVENT, onOverlay);
    }
  });

  it('handles 1-9 instant keyboard shortcuts on Asks tab while ignoring text inputs, plus snooze/wake', () => {
    publishModHostSlice('asks', SAMPLE_ASKS);

    const resolvedEvents: unknown[] = [];
    const onResolve = (e: Event) => resolvedEvents.push((e as CustomEvent).detail);
    window.addEventListener(MOD_RESOLVE_APPROVAL_EVENT, onResolve);

    try {
      render(
        <div>
          <input data-testid="external-input" type="text" />
          <DecisionsInboxMod {...makeModProps('right-dock', 'right-dock')} />
        </div>
      );

      expect(screen.getByTestId('decisions-ask-ask-approve-1')).toBeTruthy();
      expect(screen.getByText('Read-only verification command.')).toBeTruthy();

      // Typing '1' inside an input must NOT fire the global shortcut
      const input = screen.getByTestId('external-input');
      fireEvent.keyDown(input, { key: '1' });
      expect(resolvedEvents).toHaveLength(0);

      // Pressing '1' on window resolves the selected ask with option #1 (Approve)
      fireEvent.keyDown(window, { key: '1' });
      expect(resolvedEvents).toHaveLength(1);
      expect(resolvedEvents[0]).toMatchObject({
        approvalId: 'ask-approve-1',
        decision: 'approve',
      });

      // Snooze ask-1 -> moves to folded snoozed shelf -> Wake restores it
      fireEvent.click(screen.getByTestId('decisions-snooze-ask-approve-1'));
      expect(screen.queryByTestId('decisions-ask-ask-approve-1')).toBeNull();
      expect(screen.getByTestId('decisions-snoozed-shelf')).toBeTruthy();

      fireEvent.click(screen.getByTestId('decisions-snoozed-toggle'));
      fireEvent.click(screen.getByTestId('decisions-wake-ask-approve-1'));
      expect(screen.getByTestId('decisions-ask-ask-approve-1')).toBeTruthy();

      // Synced counts on extensionSharedBus
      const counts = getShared<DecisionsInboxCounts>(DECISIONS_INBOX_COUNTS_BUS_KEY);
      expect(counts?.unsnoozedAsks).toBe(2);
    } finally {
      window.removeEventListener(MOD_RESOLVE_APPROVAL_EVENT, onResolve);
    }
  });

  it('supports Findings tab (send to agent + dismiss) and PRs tab (open Git Workbench + send comments)', () => {
    setShared(DECISIONS_INBOX_FINDINGS_BUS_KEY, [
      {
        id: 'find-1',
        severity: 'high',
        summary: 'Missing abort controller cleanup on unmount',
        filePath: 'src/lib/stream.ts',
        line: 88,
        createdAtMs: Date.now(),
      },
    ]);
    setShared(GIT_WORKBENCH_PR_SUMMARY_BUS_KEY, [
      {
        id: 'pr-42',
        number: 42,
        title: 'Upgrade Supervision Console',
        branch: 'feat/decisions-inbox',
        status: 'awaiting-review',
        unresolvedComments: 2,
        failingChecks: 0,
      },
    ]);

    const promptEvents: unknown[] = [];
    const overlayEvents: unknown[] = [];
    const onPrompt = (e: Event) => promptEvents.push((e as CustomEvent).detail);
    const onOverlay = (e: Event) => overlayEvents.push((e as CustomEvent).detail);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
    window.addEventListener(MOD_OVERLAY_OPEN_EVENT, onOverlay);

    try {
      render(
        <DecisionsInboxMod {...makeModProps('right-dock', 'right-dock')} />
      );

      // Switch to Findings tab
      fireEvent.click(screen.getByRole('tab', { name: /Findings/i }));
      expect(screen.getByTestId('decisions-findings-list')).toBeTruthy();
      fireEvent.click(screen.getByTestId('decisions-find-send-find-1'));
      expect(promptEvents).toHaveLength(1);
      expect((promptEvents[0] as { text: string }).text).toContain('src/lib/stream.ts:88');

      fireEvent.click(screen.getByTestId('decisions-find-dismiss-find-1'));
      expect(screen.queryByTestId('decisions-find-send-find-1')).toBeNull();

      // Switch to PRs tab
      fireEvent.click(screen.getByRole('tab', { name: /PRs/i }));
      expect(screen.getByTestId('decisions-prs-list')).toBeTruthy();

      fireEvent.click(screen.getByTestId('decisions-pr-workbench-pr-42'));
      expect(overlayEvents).toHaveLength(1);
      expect(overlayEvents[0]).toMatchObject({ modId: 'git-workbench' });

      fireEvent.click(screen.getByTestId('decisions-pr-send-pr-42'));
      expect(promptEvents).toHaveLength(2);
      expect((promptEvents[1] as { text: string }).text).toContain('PR #42');
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
      window.removeEventListener(MOD_OVERLAY_OPEN_EVENT, onOverlay);
    }
  });
});
