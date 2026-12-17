import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AppLifecycleSettings } from '../../../lib/ipc/appLifecycle';

const { mockGetSettings, mockUpdateSettings } = vi.hoisted(() => ({
  mockGetSettings: vi.fn(),
  mockUpdateSettings: vi.fn(),
}));

vi.mock('../../../lib/ipc/appLifecycle', () => ({
  appLifecycleGetSettings: mockGetSettings,
  appLifecycleUpdateSettings: mockUpdateSettings,
}));

import { BackgroundLifecycleCard } from './BackgroundLifecycleCard';
import { resetAllSettingsHydrationCachesForTest } from './settingsHydrationCache';

const BASE_SETTINGS: AppLifecycleSettings = {
  closeBehavior: 'ask',
  launchDaemonOnLogin: false,
  pauseOnBattery: true,
  throttleWhenHidden: true,
};

describe('BackgroundLifecycleCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllSettingsHydrationCachesForTest();
    mockGetSettings.mockResolvedValue(BASE_SETTINGS);
    mockUpdateSettings.mockImplementation(async (args) => ({ ...BASE_SETTINGS, ...args }));
  });

  afterEach(() => {
    cleanup();
  });

  it('loads settings and updates close behavior and switches', async () => {
    render(<BackgroundLifecycleCard />);

    await waitFor(() => {
      expect(screen.getByTestId('lifecycle-close-ask').getAttribute('aria-pressed')).toBe('true');
    });

    fireEvent.click(screen.getByTestId('lifecycle-close-tray'));
    await waitFor(() => {
      expect(mockUpdateSettings).toHaveBeenCalledWith({ closeBehavior: 'tray' });
      expect(screen.getByTestId('lifecycle-close-tray').getAttribute('aria-pressed')).toBe('true');
    });

    fireEvent.click(screen.getByTestId('lifecycle-daemon-login-switch'));
    await waitFor(() => {
      expect(mockUpdateSettings).toHaveBeenCalledWith({ launchDaemonOnLogin: true });
    });

    fireEvent.click(screen.getByTestId('lifecycle-throttle-hidden-switch'));
    await waitFor(() => {
      expect(mockUpdateSettings).toHaveBeenCalledWith({ throttleWhenHidden: false });
    });

    fireEvent.click(screen.getByTestId('lifecycle-pause-battery-switch'));
    await waitFor(() => {
      expect(mockUpdateSettings).toHaveBeenCalledWith({ pauseOnBattery: false });
    });
  });

  it('shows error alert when update fails', async () => {
    mockUpdateSettings.mockRejectedValueOnce(new Error('Permission denied'));
    render(<BackgroundLifecycleCard />);

    await waitFor(() => {
      expect(screen.getByTestId('lifecycle-close-quit')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('lifecycle-close-quit'));
    await waitFor(() => {
      expect(screen.getByTestId('background-lifecycle-error').textContent).toContain(
        'Permission denied'
      );
    });
  });
});
