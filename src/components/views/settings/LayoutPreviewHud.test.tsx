import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  LayoutPreviewHud,
  SETTINGS_PREVIEW_HUD_EVENT,
  dispatchSettingsPreviewHud,
  type SettingsPreviewHudDetail,
} from './LayoutPreviewHud';

describe('LayoutPreviewHud', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('es');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });
  it('renders nothing when inactive', () => {
    const { container } = render(
      <LayoutPreviewHud
        active={false}
        layoutId="focus-studio"
        layoutName="Focus Studio"
        onConfirm={vi.fn()}
        onReturnToGallery={vi.fn()}
        onRevert={vi.fn()}
      />
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('layout-preview-hud')).not.toBeInTheDocument();
  });

  it('renders floating preview pill with layout name and triggers Confirmar, Volver a Galería, and Revertir', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onReturnToGallery = vi.fn();
    const onRevert = vi.fn();

    render(
      <LayoutPreviewHud
        active={true}
        layoutId="code-cockpit"
        layoutName="Code Cockpit"
        onConfirm={onConfirm}
        onReturnToGallery={onReturnToGallery}
        onRevert={onRevert}
      />
    );

    const hud = screen.getByTestId('layout-preview-hud');
    expect(hud).toBeInTheDocument();
    expect(hud).toHaveAttribute('data-layout-id', 'code-cockpit');
    expect(hud).toHaveTextContent(/Vista previa:\s*Code Cockpit/i);

    await user.click(screen.getByRole('button', { name: /^Confirmar$/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /^Volver a Galería$/i }));
    expect(onReturnToGallery).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /^Revertir$/i }));
    expect(onRevert).toHaveBeenCalledTimes(1);
  });

  it('dispatches kite:settings-preview-hud custom event with full detail payload', () => {
    const received: SettingsPreviewHudDetail[] = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent<SettingsPreviewHudDetail>).detail);
    };
    window.addEventListener(SETTINGS_PREVIEW_HUD_EVENT, listener);

    const onConfirm = vi.fn();
    const onRevert = vi.fn();
    dispatchSettingsPreviewHud({
      active: true,
      layoutId: 'swarm-deck',
      layoutName: 'Swarm Deck',
      onConfirm,
      onRevert,
    });

    window.removeEventListener(SETTINGS_PREVIEW_HUD_EVENT, listener);

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      active: true,
      layoutId: 'swarm-deck',
      layoutName: 'Swarm Deck',
      onConfirm,
      onRevert,
    });
  });

  it('switches live between English default and Spanish copy', () => {
    resetAppLocaleForTests();
    render(
      <LayoutPreviewHud
        active={true}
        layoutId="focus-studio"
        layoutName="Focus Studio"
        onConfirm={vi.fn()}
        onReturnToGallery={vi.fn()}
        onRevert={vi.fn()}
      />
    );

    const hud = screen.getByTestId('layout-preview-hud');
    expect(hud).toHaveTextContent(/Preview:\s*Focus Studio/i);
    expect(screen.getByRole('button', { name: /^Confirm$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Back to Gallery$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Revert$/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(hud).toHaveTextContent(/Vista previa:\s*Focus Studio/i);
    expect(screen.getByRole('button', { name: /^Confirmar$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Volver a Galería$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Revertir$/i })).toBeInTheDocument();
  });
});
