import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SettingsView } from '../SettingsView';
import {
  getTerminalAppearancePrefs,
  setTerminalAppearancePrefs,
} from '../../../lib/terminalAppearancePrefs';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

describe('SettingsView — Terminal Appearance & Typography', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
    localStorage.setItem('kite.settingsTab', 'terminal');
    vi.restoreAllMocks();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders Appearance & Typography section with default values', async () => {
    render(<SettingsView />);

    expect(
      await screen.findByText('Appearance & Typography', undefined, { timeout: 12000 })
    ).toBeInTheDocument();
    expect(screen.getByText('Render engine')).toBeInTheDocument();
    expect(screen.getByText('Font family')).toBeInTheDocument();
    expect(screen.getByText('Font size')).toBeInTheDocument();
    expect(screen.getByText('Line height')).toBeInTheDocument();
    expect(screen.getByText('Cursor style')).toBeInTheDocument();

    expect(screen.getAllByText('GhostGrid · 2D').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /DOM · Clásico/i })).not.toBeInTheDocument();

    // Default font size is 13 px
    expect(screen.getByText('13 px')).toBeInTheDocument();

    // Default line height is Classic (1.16)
    const lineHeightClassic = screen.getByRole('button', { name: /Classic \(1\.16\)/i });
    expect(lineHeightClassic).toHaveAttribute('aria-pressed', 'true');

    // Default cursor style is Bar
    const cursorBar = screen.getByRole('button', { name: /Bar/i });
    expect(cursorBar).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps GhostGrid as the only terminal renderer', async () => {
    render(<SettingsView />);

    await screen.findByText('Appearance & Typography');
    expect(screen.queryByRole('button', { name: /WebGL/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /DOM · Clásico/i })).not.toBeInTheDocument();

    act(() => {
      setTerminalAppearancePrefs({ renderer: 'dom' });
    });

    expect(getTerminalAppearancePrefs().renderer).toBe('canvas');
  });

  it('adjusts font size with stepper buttons and resets to default', async () => {
    const user = userEvent.setup();
    render(<SettingsView />);

    const incBtn = await screen.findByRole('button', { name: 'Increase font size' });
    const decBtn = screen.getByRole('button', { name: 'Decrease font size' });

    // Step up to 14 px
    await user.click(incBtn);
    expect(screen.getByText('14 px')).toBeInTheDocument();
    expect(getTerminalAppearancePrefs().fontSize).toBe(14);

    // Reset button should now be visible
    const resetBtn = screen.getByRole('button', { name: /Reset/i });
    expect(resetBtn).toBeInTheDocument();

    // Click reset -> goes back to 13 px and reset button disappears
    await user.click(resetBtn);
    expect(screen.getByText('13 px')).toBeInTheDocument();
    expect(getTerminalAppearancePrefs().fontSize).toBe(13);
    expect(screen.queryByRole('button', { name: /Reset/i })).not.toBeInTheDocument();

    // Step down to 12 px
    await user.click(decBtn);
    expect(screen.getByText('12 px')).toBeInTheDocument();
    expect(getTerminalAppearancePrefs().fontSize).toBe(12);
  });

  it('switches line height presets', async () => {
    const user = userEvent.setup();
    render(<SettingsView />);

    const balancedBtn = await screen.findByRole('button', { name: /Balanced \(1\.08\)/i });
    await user.click(balancedBtn);

    expect(balancedBtn).toHaveAttribute('aria-pressed', 'true');
    expect(getTerminalAppearancePrefs().lineHeight).toBe(1.08);

    const compactBtn = screen.getByRole('button', { name: /Compact \(1\.0\)/i });
    await user.click(compactBtn);

    expect(compactBtn).toHaveAttribute('aria-pressed', 'true');
    expect(getTerminalAppearancePrefs().lineHeight).toBe(1.0);
  });

  it('switches cursor style between Bar, Block, and Underline', async () => {
    const user = userEvent.setup();
    render(<SettingsView />);

    const blockBtn = await screen.findByRole('button', { name: /Block/i });
    await user.click(blockBtn);

    expect(blockBtn).toHaveAttribute('aria-pressed', 'true');
    expect(getTerminalAppearancePrefs().cursorStyle).toBe('block');

    const underlineBtn = screen.getByRole('button', { name: /Underline/i });
    await user.click(underlineBtn);

    expect(underlineBtn).toHaveAttribute('aria-pressed', 'true');
    expect(getTerminalAppearancePrefs().cursorStyle).toBe('underline');
  });

  it('reacts to external TERMINAL_APPEARANCE_CHANGED_EVENT broadcasts', async () => {
    render(<SettingsView />);

    act(() => {
      setTerminalAppearancePrefs({
        fontSize: 18,
        cursorStyle: 'block',
        lineHeight: 1.08,
        renderer: 'dom',
      });
    });

    expect(await screen.findByText('18 px')).toBeInTheDocument();
    expect(getTerminalAppearancePrefs().renderer).toBe('canvas');
    expect(screen.getByRole('button', { name: /Block/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Balanced \(1\.08\)/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('switches TerminalTab copy live between English and Spanish', async () => {
    render(<SettingsView />);

    expect(await screen.findByText('Appearance & Typography')).toBeInTheDocument();
    expect(screen.getByText('Links & Web Navigation')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(await screen.findByText('Apariencia y Tipografía')).toBeInTheDocument();
    expect(screen.getByText('Enlaces y Navegación Web')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Barra/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(await screen.findByText('Appearance & Typography')).toBeInTheDocument();
  });
});
