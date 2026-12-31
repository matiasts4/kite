import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingBrowserApproval } from '../../types';
import { GlobalBrowserApprovalHost } from './GlobalBrowserApprovalHost';

type ListenerCallback = (event: { payload: unknown }) => void;

const tauriMocks = vi.hoisted(() => ({
  listeners: new Map<string, ListenerCallback[]>(),
  listBrowserApprovals: vi.fn(),
  resolveBrowserApproval: vi.fn(),
  isTauriEnvironment: vi.fn(() => true),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((eventName: string, handler: ListenerCallback) => {
    const existing = tauriMocks.listeners.get(eventName) ?? [];
    existing.push(handler);
    tauriMocks.listeners.set(eventName, existing);
    return Promise.resolve(() => {
      const list = tauriMocks.listeners.get(eventName) ?? [];
      tauriMocks.listeners.set(
        eventName,
        list.filter((fn) => fn !== handler)
      );
    });
  }),
}));

vi.mock('../../lib/ipc', () => ({
  isTauriEnvironment: () => tauriMocks.isTauriEnvironment(),
  listBrowserApprovals: () => tauriMocks.listBrowserApprovals(),
  resolveBrowserApproval: (params: unknown) => tauriMocks.resolveBrowserApproval(params),
}));

vi.mock('../../lib/browserOcclusion', () => ({
  useBrowserOverlayOcclusion: vi.fn(),
}));

const sampleApproval: PendingBrowserApproval = {
  id: 'bapr-global-1',
  kind: 'navigation',
  url: 'https://staging.example.com/admin',
  ruleHint: 'staging.example.com',
  reason: 'Browser actuation on staging.example.com requires approval',
  surfaceId: 'agent-tab-1',
  threadId: 'thread-42',
  createdAtMs: 1700000000000,
};

describe('GlobalBrowserApprovalHost', () => {
  beforeEach(() => {
    tauriMocks.listeners.clear();
    tauriMocks.isTauriEnvironment.mockReturnValue(true);
    tauriMocks.listBrowserApprovals.mockReset().mockResolvedValue({ ok: true, pending: [] });
    tauriMocks.resolveBrowserApproval.mockReset().mockResolvedValue({ ok: true });
  });

  it('renders and resolves approvals from Tauri events even when BrowserView is unmounted', async () => {
    const attentionCounts: number[] = [];
    const onAttention = (e: Event) => {
      const detail = (e as CustomEvent<{ pendingCount?: number }>).detail;
      if (typeof detail?.pendingCount === 'number') {
        attentionCounts.push(detail.pendingCount);
      }
    };
    let notifRefreshes = 0;
    const onNotif = () => {
      notifRefreshes += 1;
    };
    window.addEventListener('kite:browser-attention-count', onAttention);
    window.addEventListener('kite:notifications-refresh', onNotif);

    render(
      <GlobalBrowserApprovalHost
        threads={[{ id: 'thread-42', title: 'QA Staging Run' }]}
      />
    );

    expect(screen.queryByTestId('global-browser-approval-host')).toBeNull();
    await waitFor(() => {
      expect(tauriMocks.listeners.get('browser:approval-requested')?.length).toBe(1);
    });

    act(() => {
      for (const cb of tauriMocks.listeners.get('browser:approval-requested') ?? []) {
        cb({ payload: sampleApproval });
      }
    });

    expect(screen.getByTestId('global-browser-approval-host')).toBeTruthy();
    expect(screen.getByText('staging.example.com')).toBeTruthy();
    expect(screen.getByText('QA Staging Run')).toBeTruthy();
    expect(attentionCounts).toContain(1);
    expect(notifRefreshes).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByTestId('global-browser-approval-allow-domain'));
    await waitFor(() => {
      expect(tauriMocks.resolveBrowserApproval).toHaveBeenCalledWith({
        approvalId: 'bapr-global-1',
        decision: 'allow_domain',
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('global-browser-approval-host')).toBeNull();
    });
    expect(attentionCounts[attentionCounts.length - 1]).toBe(0);

    window.removeEventListener('kite:browser-attention-count', onAttention);
    window.removeEventListener('kite:notifications-refresh', onNotif);
  });

  it('dismisses synchronously when browser:approval-resolved arrives (including timeout payloads)', async () => {
    tauriMocks.listBrowserApprovals.mockResolvedValue({
      ok: true,
      pending: [sampleApproval],
    });

    render(<GlobalBrowserApprovalHost />);
    await waitFor(() => {
      expect(screen.getByTestId('global-browser-approval-host')).toBeTruthy();
    });

    act(() => {
      for (const cb of tauriMocks.listeners.get('browser:approval-resolved') ?? []) {
        cb({
          payload: {
            ok: true,
            id: 'bapr-global-1',
            approvalId: 'bapr-global-1',
            decision: 'timeout',
            timedOut: true,
          },
        });
      }
    });

    await waitFor(() => {
      expect(screen.queryByTestId('global-browser-approval-host')).toBeNull();
    });
  });

  it('surfaces backend errors cleanly without silently dropping the approval card', async () => {
    tauriMocks.listBrowserApprovals.mockResolvedValue({
      ok: true,
      pending: [sampleApproval],
    });
    tauriMocks.resolveBrowserApproval.mockResolvedValue({
      ok: false,
      error: 'Policy file locked',
    });

    render(<GlobalBrowserApprovalHost />);
    await waitFor(() => {
      expect(screen.getByTestId('global-browser-approval-host')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('global-browser-approval-deny'));
    await waitFor(() => {
      expect(screen.getByText('Policy file locked')).toBeTruthy();
    });
    expect(screen.getByTestId('global-browser-approval-host')).toBeTruthy();
  });
});
