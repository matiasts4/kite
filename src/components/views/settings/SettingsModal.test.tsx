import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests } from '../../../lib/i18n';

const { invokeSpy, defaultInvokeRef } = vi.hoisted(() => ({
  invokeSpy: vi.fn(),
  defaultInvokeRef: {
    fn: null as null | ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>),
  },
}));

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  defaultInvokeRef.fn = actual.invokeCommand as (
    cmd: string,
    args?: Record<string, unknown>
  ) => Promise<unknown>;
  invokeSpy.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
    actual.invokeCommand(cmd, args)
  );
  return {
    ...actual,
    invokeCommand: invokeSpy,
  };
});

import { SettingsView, SettingsModal, resetSettingsDictationCache } from '../SettingsView';
import { resetAllSettingsHydrationCachesForTest } from './settingsHydrationCache';
import { OPEN_SETTINGS_EVENT, openSettingsTab } from '../../../lib/settingsNav';
import { OPEN_MARKETPLACE_EVENT, type OpenMarketplaceDetail } from '../../../lib/marketplaceNav';

const DICTATION_COMMANDS = new Set([
  'read_dictation_availability',
  'read_dictation_settings',
  'list_dictation_input_devices',
]);

describe('SettingsModal / SettingsView as Modal', () => {
  // The lazy Voice tab chunk pulls a heavy dependency graph whose cold Vite transform can
  // exceed the per-assertion timeout. Warm the module once so assertions measure UI behavior.
  beforeAll(async () => {
    await Promise.all([import('./VoiceTab'), import('./KeybindingsTab')]);
  }, 60_000);

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('es');
    resetSettingsDictationCache();
    resetAllSettingsHydrationCachesForTest();
    invokeSpy.mockReset();
    invokeSpy.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (defaultInvokeRef.fn) {
        return defaultInvokeRef.fn(cmd, args);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('exports SettingsModal as an alias of SettingsView', () => {
    expect(SettingsModal).toBe(SettingsView);
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(<SettingsModal isOpen={false} onClose={vi.fn()} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders as a modal dialog with backdrop when isOpen is true', () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('settings-modal-backdrop')).toBeInTheDocument();
  });

  it('calls onClose when clicking the modal close button', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsModal isOpen={true} onClose={onClose} />);

    const closeBtn = screen.getByRole('button', { name: /Cerrar modal de configuración/i });
    await user.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when clicking the sidebar Close button', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsModal isOpen={true} onClose={onClose} />);

    const sidebarCloseBtn = screen.getByRole('button', { name: /Cerrar configuración/i });
    await user.click(sidebarCloseBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when pressing the Escape key', () => {
    const onClose = vi.fn();
    render(<SettingsModal isOpen={true} onClose={onClose} />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when clicking on the backdrop scrim', () => {
    const onClose = vi.fn();
    render(<SettingsModal isOpen={true} onClose={onClose} />);

    const backdrop = screen.getByTestId('settings-modal-backdrop');
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not call onClose when clicking inside the dialog content', () => {
    const onClose = vi.fn();
    render(<SettingsModal isOpen={true} onClose={onClose} />);

    const dialog = screen.getByRole('dialog');
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('allows switching tabs inside the modal', async () => {
    const user = userEvent.setup();
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    // Click on Atajos tab
    const shortcutsTab = screen.getByRole('button', { name: /Atajos/i });
    await user.click(shortcutsTab);

    // Header updates to Atajos and lazy chunk resolves
    expect(screen.getByRole('heading', { level: 2, name: 'Atajos' })).toBeInTheDocument();
    expect(
      await screen.findByText('Atajos de teclado', {}, { timeout: 5000 })
    ).toBeInTheDocument();
  });

  it('portals into .app-frame--scaled when present in the DOM', () => {
    const frame = document.createElement('div');
    frame.className = 'app-frame app-frame--scaled';
    document.body.appendChild(frame);

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);
    const backdrop = screen.getByTestId('settings-modal-backdrop');
    expect(frame.contains(backdrop)).toBe(true);

    document.body.removeChild(frame);
  });

  it('does not close settings modal when an open submodal intercepts Escape', async () => {
    const onCloseSettings = vi.fn();
    const user = userEvent.setup();

    render(<SettingsModal isOpen={true} onClose={onCloseSettings} />);

    // Switch to Proveedores y cuentas tab
    const quotasTab = screen.getByRole('button', { name: /Proveedores y cuentas/i });
    await user.click(quotasTab);

    // Open AddProviderModal once lazy QuotasTab resolves
    const addBtns = await screen.findAllByRole(
      'button',
      { name: /\+ agregar proveedor/i },
      { timeout: 15000 }
    );
    await user.click(addBtns[0]);

    // Verify AddProviderModal is in the document
    expect(screen.getByText('Agregar proveedores de IA')).toBeInTheDocument();

    // Press Escape - should close only AddProviderModal, not SettingsModal
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onCloseSettings).not.toHaveBeenCalled();
    expect(screen.queryByText('Agregar proveedores de IA')).toBeNull();

    // Now that the submodal is closed, pressing Escape closes SettingsModal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseSettings).toHaveBeenCalledTimes(1);
  });

  it('defers Voice dictation IPC discovery while closed and prewarms on modal open', async () => {
    const { rerender } = render(<SettingsModal isOpen={false} onClose={vi.fn()} />);
    expect(
      invokeSpy.mock.calls.filter(([cmd]) => DICTATION_COMMANDS.has(String(cmd)))
    ).toHaveLength(0);

    rerender(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="general" />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
      expect(
        invokeSpy.mock.calls.filter(([cmd]) => DICTATION_COMMANDS.has(String(cmd))).length
      ).toBeGreaterThan(0);
    });
  });

  it('prewarms Voice dictation IPC once on open and reuses cached state on switching to Voice or reopening', async () => {
    const user = userEvent.setup();

    invokeSpy.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'read_dictation_availability') {
        return Promise.resolve({
          state: 'available',
          canRequestPermission: false,
          canStart: true,
          guidance: 'Ready',
          localEngines: [],
        });
      }
      if (cmd === 'read_dictation_settings') {
        return Promise.resolve({
          schemaVersion: 1,
          mode: 'local',
          localEngine: null,
          language: 'auto',
          deviceId: 'mic-1',
          cuesEnabled: true,
          shortcut: { kind: 'standard' },
        });
      }
      if (cmd === 'list_dictation_input_devices') {
        return Promise.resolve({
          devices: [{ id: 'mic-1', name: 'Studio Mic', isBluetooth: false }],
          selectedId: 'mic-1',
        });
      }
      return defaultInvokeRef.fn ? defaultInvokeRef.fn(cmd, args) : Promise.resolve(undefined);
    });

    const { unmount } = render(
      <SettingsModal isOpen={true} onClose={vi.fn()} initialTab="general" />
    );

    await waitFor(
      () => {
        const dictationCalls = invokeSpy.mock.calls.map(([cmd]) => String(cmd));
        expect(dictationCalls.filter((c) => c === 'read_dictation_availability')).toHaveLength(1);
        expect(dictationCalls.filter((c) => c === 'read_dictation_settings')).toHaveLength(1);
        expect(dictationCalls.filter((c) => c === 'list_dictation_input_devices')).toHaveLength(1);
      },
      { timeout: 5000 }
    );

    await user.click(screen.getByRole('button', { name: /Voz y Dictado/i }));
    expect(
      await screen.findByText('Privacidad de voz', {}, { timeout: 5000 })
    ).toBeInTheDocument();

    unmount();

    render(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="voice" />);
    expect(
      await screen.findByText('Privacidad de voz', {}, { timeout: 5000 })
    ).toBeInTheDocument();

    const dictationCallsAfterReopen = invokeSpy.mock.calls.map(([cmd]) => String(cmd));
    expect(
      dictationCallsAfterReopen.filter((c) => c === 'read_dictation_availability')
    ).toHaveLength(1);
    expect(
      dictationCallsAfterReopen.filter((c) => c === 'read_dictation_settings')
    ).toHaveLength(1);
    expect(
      dictationCallsAfterReopen.filter((c) => c === 'list_dictation_input_devices')
    ).toHaveLength(1);
  });

  it('renders Chat tab with standard settings card radio group and updates tool visibility preference', async () => {
    const user = userEvent.setup();
    render(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="chat" />);

    const radioGroup = await screen.findByRole('radiogroup', { name: /Visibilidad de herramientas/i });
    expect(radioGroup).toHaveClass('ui-card');

    const zenRadio = screen.getByRole('radio', { name: /Modo Zen/i });
    expect(zenRadio).toHaveClass('ui-card__row', 'settings-row', 'settings-choice-row');
    expect(zenRadio).toHaveAttribute('aria-checked', 'false');

    await user.click(zenRadio);
    expect(zenRadio).toHaveAttribute('aria-checked', 'true');
  });

  it('renders follow-up action preference radio group in Chat tab and persists Queue vs Steer', async () => {
    const user = userEvent.setup();
    render(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="chat" />);

    const followUpGroup = await screen.findByRole('radiogroup', {
      name: /Acción al enviar con turno activo/i,
    });
    expect(followUpGroup).toHaveClass('ui-card');

    const queueRadio = screen.getByRole('radio', { name: /Encolar mensaje/i });
    const steerRadio = screen.getByRole('radio', { name: /Redirigir turno/i });
    expect(queueRadio).toHaveAttribute('aria-checked', 'true');
    expect(steerRadio).toHaveAttribute('aria-checked', 'false');

    await user.click(steerRadio);
    expect(steerRadio).toHaveAttribute('aria-checked', 'true');
    expect(localStorage.getItem('kite_default_follow_up')).toBe('steer');
  });

  it('omits Layouts & Mods, Plugins, and Routines from Settings and redirects legacy openSettingsTab calls to Gallery', async () => {
    const marketplaceEvents: OpenMarketplaceDetail[] = [];
    const settingsEvents: unknown[] = [];
    const onMkt = (e: Event) => {
      marketplaceEvents.push((e as CustomEvent<OpenMarketplaceDetail>).detail ?? {});
    };
    const onSettings = (e: Event) => {
      settingsEvents.push((e as CustomEvent).detail);
    };
    window.addEventListener(OPEN_MARKETPLACE_EVENT, onMkt);
    window.addEventListener(OPEN_SETTINGS_EVENT, onSettings);

    try {
      localStorage.setItem('kite.settingsTab', 'plugins');
      render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

      // Stale saved 'plugins' tab normalizes safely to General
      expect(await screen.findByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();

      // Duplicated Gallery/Routines tabs are absent from Settings navigation
      expect(document.querySelector('[data-settings-nav="layouts-mods"]')).toBeNull();
      expect(document.querySelector('[data-settings-nav="plugins"]')).toBeNull();
      expect(document.querySelector('[data-settings-nav="routines"]')).toBeNull();

      // Legacy openSettingsTab calls route straight to Gallery without opening Settings
      openSettingsTab('layouts-mods');
      openSettingsTab('plugins');
      openSettingsTab('integrations');

      expect(settingsEvents).toHaveLength(0);
      expect(marketplaceEvents).toEqual([
        { pillar: 'layouts', subTab: 'gallery' },
        { pillar: 'plugins', subTab: 'installed' },
        { pillar: 'plugins', subTab: 'installed' },
      ]);
    } finally {
      window.removeEventListener(OPEN_MARKETPLACE_EVENT, onMkt);
      window.removeEventListener(OPEN_SETTINGS_EVENT, onSettings);
    }
  });

  it('switches Settings tabs, headings, close labels, and GeneralTab content live between English and Spanish', async () => {
    const user = userEvent.setup();
    resetAppLocaleForTests('en');

    render(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="general" />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close settings modal' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keybindings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Providers & Accounts' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 2, name: 'Appearance' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeInTheDocument();

    await user.click(screen.getByTestId('settings-language-es'));

    expect(screen.getByRole('heading', { level: 1, name: 'Configuración' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar configuración' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar modal de configuración' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Atajos' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notificaciones' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Proveedores y cuentas' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Apariencia' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buscar actualizaciones' })).toBeInTheDocument();

    await user.click(screen.getByTestId('settings-language-en'));

    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keybindings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Appearance' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeInTheDocument();
  });

  it('supports header Back/Forward history navigation and Alt+Arrow shortcuts across tabs and inline subviews', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    resetAppLocaleForTests('en');

    render(<SettingsModal isOpen={true} onClose={onClose} initialTab="general" />);

    const backBtn = await screen.findByTestId('settings-nav-back');
    const forwardBtn = screen.getByTestId('settings-nav-forward');
    expect(backBtn).toBeDisabled();
    expect(forwardBtn).toBeDisabled();

    // Open Privacy Policy inline inside Settings (no second dialog)
    const privacyBtn = await screen.findByRole('button', { name: 'View privacy policy' });
    await user.click(privacyBtn);

    expect(await screen.findByTestId('legal-notice-inline-privacy')).toBeInTheDocument();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(screen.getByTestId('settings-breadcrumb-parent')).toHaveTextContent('General');
    expect(backBtn).toBeEnabled();
    expect(forwardBtn).toBeDisabled();

    // Navigate Back via top-bar button
    await user.click(backBtn);
    expect(screen.queryByTestId('legal-notice-inline-privacy')).not.toBeInTheDocument();
    expect(backBtn).toBeDisabled();
    expect(forwardBtn).toBeEnabled();

    // Navigate Forward via Alt+ArrowRight
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    expect(await screen.findByTestId('legal-notice-inline-privacy')).toBeInTheDocument();
    expect(backBtn).toBeEnabled();

    // Escape exits inline subview without closing Settings
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('legal-notice-inline-privacy')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Switch tab to Chat, then Alt+ArrowLeft goes back to General
    await user.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Chat' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
  });

  it('renders 5 grouped sidebar sections, routes legacy aliases, and links General to Appearance', async () => {
    const user = userEvent.setup();
    resetAppLocaleForTests('en');

    render(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="providers" />);

    // Legacy 'providers' alias resolves to Providers & Accounts
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Providers & Accounts' })
    ).toBeInTheDocument();

    // All 5 semantic group headers are rendered
    expect(screen.getByText('General & Workspace')).toBeInTheDocument();
    expect(screen.getByText('Environment')).toBeInTheDocument();
    expect(screen.getByText('AI, Providers & Runtime')).toBeInTheDocument();
    expect(screen.getByText('Voice & Assistant')).toBeInTheDocument();
    expect(screen.getByText('Remote & Updates')).toBeInTheDocument();

    // GeneralTab links directly to Appearance instead of duplicating Light/Dark toggle
    await user.click(screen.getByRole('button', { name: 'General' }));
    const openAppearanceBtn = await screen.findByTestId('general-open-appearance-btn');
    await user.click(openAppearanceBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Appearance' })).toHaveAttribute(
        'aria-current',
        'page'
      );
    });
    expect(
      (await screen.findAllByRole('heading', { level: 2, name: 'Appearance' })).length
    ).toBeGreaterThan(0);
  });
});
