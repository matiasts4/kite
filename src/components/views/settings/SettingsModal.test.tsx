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

const DICTATION_COMMANDS = new Set([
  'read_dictation_availability',
  'read_dictation_settings',
  'list_dictation_input_devices',
]);

describe('SettingsModal / SettingsView as Modal', () => {
  // The lazy Voice tab chunk pulls a heavy dependency graph whose cold Vite transform can
  // exceed the per-assertion timeout. Warm the module once so assertions measure UI behavior.
  beforeAll(async () => {
    await import('./VoiceTab');
  }, 60_000);

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('es');
    resetSettingsDictationCache();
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

  it('defers Voice dictation IPC discovery when closed or opening on non-Voice tabs', async () => {
    const user = userEvent.setup();

    const { rerender } = render(<SettingsModal isOpen={false} onClose={vi.fn()} />);
    expect(
      invokeSpy.mock.calls.filter(([cmd]) => DICTATION_COMMANDS.has(String(cmd)))
    ).toHaveLength(0);

    rerender(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="general" />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Proveedores y cuentas/i }));
    await screen.findAllByRole('button', { name: /\+ agregar proveedor/i }, { timeout: 15000 });

    expect(
      invokeSpy.mock.calls.filter(([cmd]) => DICTATION_COMMANDS.has(String(cmd)))
    ).toHaveLength(0);
  });

  it('loads Voice dictation IPC once on switching to Voice and reuses cached state on reopen', async () => {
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

    expect(
      invokeSpy.mock.calls.filter(([cmd]) => DICTATION_COMMANDS.has(String(cmd)))
    ).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /Voz y Dictado/i }));

    await waitFor(
      () => {
        const dictationCalls = invokeSpy.mock.calls.map(([cmd]) => String(cmd));
        expect(dictationCalls.filter((c) => c === 'read_dictation_availability')).toHaveLength(1);
        expect(dictationCalls.filter((c) => c === 'read_dictation_settings')).toHaveLength(1);
        expect(dictationCalls.filter((c) => c === 'list_dictation_input_devices')).toHaveLength(1);
      },
      { timeout: 5000 }
    );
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

  it('hides modal backdrop/dialog and renders non-occluding LayoutPreviewHud on kite:settings-preview-hud with Volver, Revertir, Escape, and Confirmar', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onConfirm = vi.fn();
    const onRevert = vi.fn();

    render(<SettingsModal isOpen={true} onClose={onClose} initialTab="customizations" />);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const openPreview = () => {
      fireEvent(
        window,
        new CustomEvent('kite:settings-preview-hud', {
          detail: {
            active: true,
            layoutId: 'focus-studio',
            layoutName: 'Focus Studio',
            onConfirm,
            onRevert,
          },
        })
      );
    };

    // 1. Activate preview HUD -> modal hidden, HUD visible
    openPreview();
    const hud = await screen.findByTestId('layout-preview-hud');
    expect(hud).toHaveTextContent(/Vista previa:\s*Focus Studio/i);
    expect(screen.getByTestId('settings-modal-backdrop')).toHaveAttribute('hidden');
    expect(screen.queryByRole('dialog')).toBeNull();

    // 2. Volver a Galería restores modal without reverting or closing
    await user.click(screen.getByRole('button', { name: /^Volver a Galería$/i }));
    expect(screen.queryByTestId('layout-preview-hud')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onRevert).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // 3. Revertir reverts preview and restores modal without closing
    openPreview();
    await screen.findByTestId('layout-preview-hud');
    await user.click(screen.getByRole('button', { name: /^Revertir$/i }));
    expect(onRevert).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('layout-preview-hud')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // 4. Escape key while preview HUD is active reverts and restores modal (does NOT close SettingsModal)
    openPreview();
    await screen.findByTestId('layout-preview-hud');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onRevert).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('layout-preview-hud')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // 5. Confirmar applies layout, closes preview HUD, and closes SettingsModal
    openPreview();
    await screen.findByTestId('layout-preview-hud');
    await user.click(screen.getByRole('button', { name: /^Confirmar$/i }));
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('layout-preview-hud')).not.toBeInTheDocument();
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('exposes dedicated Layouts y Mods tab separately from Personalización (S8)', async () => {
    const user = userEvent.setup();
    render(<SettingsModal isOpen={true} onClose={vi.fn()} initialTab="customizations" />);

    expect(
      await screen.findByText('Paquetes de tema oscuro', {}, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(screen.queryByTestId('settings-layouts-mods-tab')).not.toBeInTheDocument();

    const layoutsModsNavBtn = screen.getByRole('button', { name: /Layouts y Mods/i });
    expect(layoutsModsNavBtn).toHaveAttribute('data-settings-nav', 'layouts-mods');
    await user.click(layoutsModsNavBtn);

    expect(
      await screen.findByTestId('settings-layouts-mods-tab', {}, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(screen.getByText('Galería de Layouts y Mods')).toBeInTheDocument();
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

  it('reuses SettingsModal inline for plugin connector configuration and install flows with Back/Forward navigation', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    resetAppLocaleForTests('en');

    render(<SettingsModal isOpen={true} onClose={onClose} initialTab="plugins" />);

    const githubCard = await screen.findByText('GitHub', {}, { timeout: 10000 });
    await user.click(githubCard);

    // Connector details render inline inside Settings (no stacked <dialog open> or second dialog)
    expect(await screen.findByTestId('plugin-details-inline-view')).toBeInTheDocument();
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(0);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(screen.getByTestId('settings-breadcrumb-parent')).toHaveTextContent('Plugins');

    // Back returns to Plugins list, Forward restores GitHub inline view
    const backBtn = screen.getByTestId('settings-nav-back');
    const forwardBtn = screen.getByTestId('settings-nav-forward');
    await user.click(backBtn);
    expect(screen.queryByTestId('plugin-details-inline-view')).not.toBeInTheDocument();
    expect(forwardBtn).toBeEnabled();

    await user.click(forwardBtn);
    expect(await screen.findByTestId('plugin-details-inline-view')).toBeInTheDocument();

    // Breadcrumb returns to Plugins, then Install extension also renders inline
    await user.click(screen.getByTestId('settings-breadcrumb-parent'));
    expect(screen.queryByTestId('plugin-details-inline-view')).not.toBeInTheDocument();

    const installBtn = screen.getByRole('button', { name: /Install extension/i });
    await user.click(installBtn);
    expect(await screen.findByTestId('install-plugin-inline-view')).toBeInTheDocument();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    // Escape exits install subview without closing Settings
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('install-plugin-inline-view')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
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
    expect(screen.getByText('Extensions & Remote')).toBeInTheDocument();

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
