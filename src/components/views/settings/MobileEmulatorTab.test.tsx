import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileEmulatorTab } from './MobileEmulatorTab';
import { resetAllSettingsHydrationCachesForTest } from './settingsHydrationCache';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const mockInvoke = vi.fn();
vi.mock('../../../lib/ipc/core', () => ({
  isTauriEnvironment: () => true,
  invokeCommand: (...args: unknown[]) => mockInvoke(...args),
  invokeFlatCommand: (...args: unknown[]) => mockInvoke(...args),
}));

describe('Settings MobileEmulatorTab', () => {
  beforeEach(() => {
    resetAllSettingsHydrationCachesForTest();
    resetAppLocaleForTests('en');
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string, args?: { settings?: Record<string, unknown> }) => {
      if (cmd === 'mobile_emulator_availability') {
        return {
          androidSdkFound: true,
          adbFound: true,
          emulatorFound: true,
          scrcpyCached: false,
          sdkRoot: 'C:\\Android\\Sdk',
          iosSupported: false,
        };
      }
      if (cmd === 'mobile_emulator_list_devices') {
        return [
          {
            id: 'kite_pixel8',
            name: 'kite_pixel8',
            platform: 'android',
            kind: 'avd',
            state: 'shutdown',
            isAvailable: true,
            avdName: 'kite_pixel8',
            ownedByKite: false,
          },
        ];
      }
      if (cmd === 'mobile_emulator_get_settings') {
        return {
          openingMode: 'last-used',
          defaultDeviceId: null,
          lastUsedDeviceId: 'kite_pixel8',
          frameMode: 'bezel',
          performancePreset: 'balanced',
          clipboardAutosync: true,
          shutdownOwnedAvdsOnQuit: true,
          allowMultipleEmulators: false,
        };
      }
      if (cmd === 'mobile_emulator_save_settings') {
        return args?.settings;
      }
      return null;
    });
  });

  afterEach(() => {
    cleanup();
    resetAllSettingsHydrationCachesForTest();
    resetAppLocaleForTests();
  });

  it('uses canonical Kite settings cards, rows, switches, and segmented indicators with zero legacy markup', async () => {
    const { container } = render(<MobileEmulatorTab />);

    await waitFor(() => {
      expect(screen.getByText(/ADB detected/i)).toBeTruthy();
      expect(screen.getByText('C:\\Android\\Sdk')).toBeTruthy();
    });

    // Zero legacy broken classes or native checkboxes.
    expect(container.querySelectorAll('.settings-card')).toHaveLength(0);
    expect(container.querySelectorAll('.settings-row__meta')).toHaveLength(0);
    expect(container.querySelectorAll('.ui-segmented__item--active')).toHaveLength(0);
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);

    // Canonical .ui-card containers and .ui-card__row.settings-row rows.
    expect(container.querySelectorAll('.ui-card').length).toBeGreaterThanOrEqual(3);
    expect(container.querySelectorAll('.ui-card__row.settings-row').length).toBeGreaterThanOrEqual(7);

    // All 3 segmented controls render an active .ui-segmented__indicator pill.
    expect(container.querySelectorAll('fieldset.ui-segmented')).toHaveLength(3);
    expect(container.querySelectorAll('.ui-segmented__indicator')).toHaveLength(3);

    // All 3 boolean toggles use canonical .ui-switch with .ui-switch__knob.
    const switches = container.querySelectorAll('button[role="switch"].ui-switch');
    expect(switches).toHaveLength(3);
    switches.forEach((sw) => {
      expect(sw.querySelector('.ui-switch__knob')).not.toBeNull();
    });

    // Toggle switches and segmented controls persist settings cleanly.
    fireEvent.click(screen.getByTestId('mobile-frame-frameless'));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'mobile_emulator_save_settings',
        expect.objectContaining({
          settings: expect.objectContaining({ frameMode: 'frameless' }),
        })
      );
    });

    fireEvent.click(screen.getByTestId('mobile-preset-lite'));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'mobile_emulator_save_settings',
        expect.objectContaining({
          settings: expect.objectContaining({ performancePreset: 'lite' }),
        })
      );
    });

    const multiSwitch = screen.getByTestId('mobile-multiple-emulators-switch');
    expect(multiSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(multiSwitch);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'mobile_emulator_save_settings',
        expect.objectContaining({
          settings: expect.objectContaining({ allowMultipleEmulators: true }),
        })
      );
    });
  });

  it('switches copy live between English and Spanish and hydrates synchronously on remount', async () => {
    const first = render(<MobileEmulatorTab />);

    await waitFor(() => {
      expect(screen.getByText('Android environment')).toBeInTheDocument();
      expect(screen.getByText('C:\\Android\\Sdk')).toBeInTheDocument();
    });

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Entorno Android')).toBeInTheDocument();
    expect(screen.getByText('Inicio y presentación')).toBeInTheDocument();
    expect(screen.getByText('Rendimiento de streaming y ciclo de vida')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    first.unmount();

    // Warm remount hydrates immediately from cache without flashing the loading message.
    render(<MobileEmulatorTab />);
    expect(screen.getByText('C:\\Android\\Sdk')).toBeInTheDocument();
    expect(screen.queryByText(/Checking Android SDK/i)).not.toBeInTheDocument();
  });
});
