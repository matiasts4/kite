import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RemoteSyncPolicy } from '../../../lib/ipc/remoteSyncPolicy';

const { mockGetPolicy, mockSetPolicy } = vi.hoisted(() => ({
  mockGetPolicy: vi.fn(),
  mockSetPolicy: vi.fn(),
}));

vi.mock('../../../lib/ipc/remoteSyncPolicy', () => ({
  remoteSyncPolicyGet: mockGetPolicy,
  remoteSyncPolicySet: mockSetPolicy,
}));

import { RemoteSyncControlsCard } from './RemoteSyncControlsCard';
import { resetAllSettingsHydrationCachesForTest } from './settingsHydrationCache';

const BASE_POLICY: RemoteSyncPolicy = {
  remoteControlEnabled: false,
  autoConnectRemoteNodes: false,
  backgroundContextSync: true,
  backgroundMemorySync: false,
  migratedFromExisting: false,
};

describe('RemoteSyncControlsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllSettingsHydrationCachesForTest();
    mockGetPolicy.mockResolvedValue(BASE_POLICY);
    mockSetPolicy.mockImplementation(async (args) => ({ ...BASE_POLICY, ...args }));
  });

  afterEach(() => {
    cleanup();
  });

  it('disables granular toggles when Master Remote Control is off and updates on toggle', async () => {
    render(<RemoteSyncControlsCard />);

    await waitFor(() => {
      expect(screen.getByTestId('remote-sync-status-badge').textContent).toBe('Paused');
    });

    const master = screen.getByTestId('remote-sync-master-switch') as HTMLButtonElement;
    const autoConnect = screen.getByTestId('remote-sync-autoconnect-switch') as HTMLButtonElement;
    const contextSync = screen.getByTestId('remote-sync-context-switch') as HTMLButtonElement;
    const memorySync = screen.getByTestId('remote-sync-memory-switch') as HTMLButtonElement;

    expect(master.getAttribute('aria-checked')).toBe('false');
    expect(autoConnect.disabled).toBe(true);
    expect(contextSync.disabled).toBe(true);
    expect(memorySync.disabled).toBe(true);

    fireEvent.click(master);

    await waitFor(() => {
      expect(mockSetPolicy).toHaveBeenCalledWith({ remoteControlEnabled: true });
      expect(screen.getByTestId('remote-sync-status-badge').textContent).toBe('Always On');
    });

    expect(autoConnect.disabled).toBe(false);
    fireEvent.click(autoConnect);

    await waitFor(() => {
      expect(mockSetPolicy).toHaveBeenCalledWith({ autoConnectRemoteNodes: true });
    });
  });

  it('rolls back and displays alert when remoteSyncPolicySet fails', async () => {
    mockSetPolicy.mockRejectedValueOnce(new Error('Daemon unavailable'));
    render(<RemoteSyncControlsCard />);

    await waitFor(() => {
      expect(screen.getByTestId('remote-sync-master-switch')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('remote-sync-master-switch'));

    await waitFor(() => {
      expect(screen.getByTestId('remote-sync-error').textContent).toContain('Daemon unavailable');
    });
    expect(screen.getByTestId('remote-sync-status-badge').textContent).toBe('Paused');
  });
});
