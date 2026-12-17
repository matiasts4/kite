import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  getWindowVisibilityState,
  isBackgroundPollingAllowed,
  markWindowResumed,
  resetWindowVisibilityStore,
  setWindowVisibilityState,
} from './windowVisibilityStore';
import {
  DEFAULT_UNDO_TTL_MS,
  dismissUndoToast,
  getUndoCloseState,
  MAX_CLOSED_ENTRIES,
  popReopenEntry,
  pushClosedEntry,
  resetUndoCloseStore,
} from './undoCloseStore';
import {
  clearViewRecoverySnapshot,
  flushViewRecoverySnapshot,
  loadViewRecoverySnapshot,
  markTabHydrated,
  saveViewRecoverySnapshot,
  StartupClock,
} from './viewRecoverySnapshot';
import { QuitGuardDialog } from '../../components/lifecycle/QuitGuardDialog';
import { CrashRecoveryBanner } from '../../components/lifecycle/CrashRecoveryBanner';
import { AppLifecycleBridge } from '../../components/lifecycle/AppLifecycleBridge';

describe('windowVisibilityStore', () => {
  beforeEach(() => resetWindowVisibilityStore());

  it('throttles when hidden or minimized and syncs DOM dataset', () => {
    expect(isBackgroundPollingAllowed()).toBe(true);
    expect(document.documentElement.dataset.windowThrottled).not.toBe('true');

    setWindowVisibilityState({ hidden: true });
    expect(getWindowVisibilityState().throttled).toBe(true);
    expect(isBackgroundPollingAllowed()).toBe(false);
    expect(document.documentElement.dataset.windowThrottled).toBe('true');

    setWindowVisibilityState({ throttleWhenHidden: false });
    expect(getWindowVisibilityState().throttled).toBe(false);
    expect(document.documentElement.dataset.windowThrottled).toBe('false');
  });

  it('throttles on battery saving and clears on resume', () => {
    setWindowVisibilityState({ powerState: 'saving', pauseOnBattery: true });
    expect(getWindowVisibilityState().throttled).toBe(true);

    setWindowVisibilityState({ powerState: 'plugged' });
    const resumed = markWindowResumed(12345);
    expect(resumed.throttled).toBe(false);
    expect(resumed.lastResumedAtMs).toBe(12345);
  });

  it('clears hidden and throttling when focus returns after hide-to-tray even if hidden was omitted', () => {
    setWindowVisibilityState({ hidden: true, minimized: false, focused: false });
    expect(getWindowVisibilityState().throttled).toBe(true);
    expect(document.documentElement.dataset.windowThrottled).toBe('true');

    setWindowVisibilityState({ minimized: false, focused: true });
    expect(getWindowVisibilityState().hidden).toBe(false);
    expect(getWindowVisibilityState().throttled).toBe(false);
    expect(document.documentElement.dataset.windowThrottled).toBe('false');
  });

  it('self-heals hidden state in AppLifecycleBridge on window focus and keeps composer popovers visible under throttling', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const lifecycleCss = fs.readFileSync('src/components/lifecycle/app-lifecycle.css', 'utf8');
    expect(lifecycleCss).toMatch(
      /:root\[data-window-throttled="true"\]\s+\.kite-floating-card[\s\S]*animation:\s*none\s*!important/
    );
    expect(lifecycleCss).toMatch(
      /:root\[data-window-throttled="true"\]\s+\.composer-command-menu[\s\S]*animation:\s*none\s*!important/
    );
    expect(lifecycleCss).not.toMatch(/:root\[data-window-throttled="true"\]\s+\*/);
    expect(lifecycleCss).toMatch(
      /:root\[data-window-throttled="true"\]\s+\.pack-shimmer-text[\s\S]*animation-play-state:\s*paused\s*!important/
    );

    setWindowVisibilityState({ hidden: true, minimized: false, focused: false });
    expect(getWindowVisibilityState().throttled).toBe(true);
    render(React.createElement(AppLifecycleBridge, {}));
    fireEvent(window, new Event('focus'));
    expect(getWindowVisibilityState().hidden).toBe(false);
    expect(getWindowVisibilityState().throttled).toBe(false);
    cleanup();
  });
});

describe('undoCloseStore', () => {
  beforeEach(() => resetUndoCloseStore());

  it('maintains 20-entry LIFO stack and checks 300s daemon reattach window', () => {
    for (let i = 0; i < MAX_CLOSED_ENTRIES + 5; i += 1) {
      pushClosedEntry({
        id: `tab-${i}`,
        kind: 'tab',
        title: `Tab ${i}`,
        closedAtMs: 1000 + i,
      });
    }
    const state = getUndoCloseState();
    expect(state.stack).toHaveLength(MAX_CLOSED_ENTRIES);
    expect(state.stack[0]?.id).toBe('tab-24');
    expect(state.latestToast?.id).toBe('tab-24');

    const withinWindow = popReopenEntry(1024 + DEFAULT_UNDO_TTL_MS - 10);
    expect(withinWindow?.entry.id).toBe('tab-24');
    expect(withinWindow?.canReattachDaemon).toBe(true);

    const expiredWindow = popReopenEntry(1023 + DEFAULT_UNDO_TTL_MS + 10);
    expect(expiredWindow?.entry.id).toBe('tab-23');
    expect(expiredWindow?.canReattachDaemon).toBe(false);
  });

  it('dismisses toast without removing stack entry', () => {
    pushClosedEntry({ id: 't1', kind: 'thread', title: 'Thread 1' });
    dismissUndoToast();
    expect(getUndoCloseState().latestToast).toBeNull();
    expect(getUndoCloseState().stack).toHaveLength(1);
  });
});

describe('viewRecoverySnapshot', () => {
  beforeEach(() => {
    clearViewRecoverySnapshot();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    clearViewRecoverySnapshot();
  });

  it('records StartupClock stages and debounces snapshot persistence', () => {
    const clock = new StartupClock(100);
    clock.mark('ipc', 142.5);
    expect(clock.reportMs()).toEqual({ ipc: 42.5 });

    saveViewRecoverySnapshot({
      activeWorkspaceId: 'ws-1',
      activeThreadId: 'th-1',
      openTabIds: ['th-1', 'th-2'],
      deferredTabIds: ['th-2'],
      draftsByThreadId: { 'th-1': 'hello' },
      scrollOffsetByThreadId: { 'th-1': 120 },
    });
    flushViewRecoverySnapshot();

    const loaded = loadViewRecoverySnapshot();
    expect(loaded?.activeThreadId).toBe('th-1');
    expect(loaded?.deferredTabIds).toEqual(['th-2']);

    const hydrated = markTabHydrated('th-2');
    expect(hydrated?.deferredTabIds).toEqual([]);
  });
});

describe('Lifecycle UI components', () => {
  afterEach(() => {
    cleanup();
    resetUndoCloseStore();
  });

  it('renders QuitGuardDialog labels and triggers actions', () => {
    const onHide = vi.fn();
    const onQuit = vi.fn();
    const onCancel = vi.fn();
    render(
      React.createElement(QuitGuardDialog, {
        onCancel,
        onConfirmQuit: onQuit,
        onHideToTray: onHide,
        open: true,
        summary: {
          continuesInDaemonCount: 1,
          stopsLocallyCount: 1,
          continuesInDaemonLabels: ['Remote node sync'],
          stopsLocallyLabels: ['Local PTY #1'],
          shouldConfirm: true,
        },
      })
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Remote node sync')).toBeTruthy();
    expect(screen.getByText('Local PTY #1')).toBeTruthy();
    fireEvent.click(screen.getByTestId('quit-guard-hide-btn'));
    fireEvent.click(screen.getByTestId('quit-guard-confirm-btn'));
    fireEvent.click(screen.getByTestId('quit-guard-cancel-btn'));
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(onQuit).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('toggles CrashRecoveryBanner log tail and handles Ctrl+Shift+T in AppLifecycleBridge', () => {
    const onDismiss = vi.fn();
    render(
      React.createElement(CrashRecoveryBanner, {
        onDismiss,
        report: { reason: 'SIGSEGV', crashLogTail: 'panic at line 42' },
      })
    );
    expect(screen.queryByTestId('crash-recovery-log-tail')).toBeNull();
    fireEvent.click(screen.getByTestId('crash-recovery-toggle-btn'));
    expect(screen.getByTestId('crash-recovery-log-tail').textContent).toContain('panic at line 42');
    fireEvent.click(screen.getByTestId('crash-recovery-dismiss-btn'));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    const onReopen = vi.fn();
    pushClosedEntry({ id: 'tab-9', kind: 'tab', title: 'Chat 9' });
    render(React.createElement(AppLifecycleBridge, { onReopenEntry: onReopen }));
    expect(screen.getByTestId('undo-close-toast')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
    expect(onReopen).toHaveBeenCalledWith(
      expect.objectContaining({ entry: expect.objectContaining({ id: 'tab-9' }) })
    );
  });

  it('keeps CrashRecoveryBanner, UndoCloseToast, and QuitGuardDialog out of flex flow via fixed lifecycle classes above StageBackdrop', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const lifecycleCss = fs.readFileSync('src/components/lifecycle/app-lifecycle.css', 'utf8');

    // Eagerly imported lifecycle CSS must pin all three overlays with position: fixed and high z-index
    expect(lifecycleCss).toMatch(/\.kite-lifecycle-crash-banner\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?z-index:\s*9[45]00;/);
    expect(lifecycleCss).toMatch(/\.kite-lifecycle-toast\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?z-index:\s*9[45]00;/);
    expect(lifecycleCss).toMatch(/\.kite-lifecycle-overlay\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?z-index:\s*9[45]00;/);

    render(
      React.createElement(CrashRecoveryBanner, {
        onDismiss: vi.fn(),
        report: {
          previousVersion: '0.1.140',
          previousPid: 4242,
          crashLogTail: '',
        },
      })
    );
    const banner = screen.getByTestId('crash-recovery-banner');
    expect(banner.classList.contains('kite-lifecycle-crash-banner')).toBe(true);
    expect(banner.classList.contains('ui-card')).toBe(false);
    expect(banner.textContent).toContain('0.1.140');
    cleanup();

    pushClosedEntry({ id: 'tab-fixed', kind: 'tab', title: 'Fixed Toast Check' });
    render(React.createElement(AppLifecycleBridge, {}));
    const toast = screen.getByTestId('undo-close-toast');
    expect(toast.classList.contains('kite-lifecycle-toast')).toBe(true);
    expect(toast.classList.contains('ui-card')).toBe(false);
    cleanup();

    render(
      React.createElement(QuitGuardDialog, {
        onCancel: vi.fn(),
        onConfirmQuit: vi.fn(),
        onHideToTray: vi.fn(),
        open: true,
        summary: {
          continuesInDaemonCount: 0,
          stopsLocallyCount: 1,
          continuesInDaemonLabels: [],
          stopsLocallyLabels: ['1 active agent turn'],
          shouldConfirm: true,
        },
      })
    );
    const dialog = screen.getByTestId('quit-guard-dialog');
    expect(dialog.classList.contains('kite-lifecycle-overlay')).toBe(true);
    const dialogPanel = dialog.querySelector('.kite-lifecycle-dialog');
    expect(dialogPanel).toBeTruthy();
    expect(dialogPanel?.classList.contains('ui-card')).toBe(false);
  });
});
