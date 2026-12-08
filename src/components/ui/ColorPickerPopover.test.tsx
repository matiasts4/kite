import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import {
  ColorPickerPopover,
  hexToHsv,
  hsvToHex,
  normalizeHexColor,
} from './ColorPickerPopover';

describe('ColorPickerPopover', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  it('converts between HEX and HSV cleanly and normalizes 3-digit / 6-digit hex inputs', () => {
    expect(normalizeHexColor('#abc')).toBe('#aabbcc');
    expect(normalizeHexColor('38BDF8')).toBe('#38bdf8');
    expect(normalizeHexColor('#22d3ee')).toBe('#22d3ee');
    expect(normalizeHexColor('not-a-hex')).toBeNull();

    const hsv = hexToHsv('#38bdf8');
    expect(hsv.h).toBeGreaterThan(190);
    expect(hsv.h).toBeLessThan(205);
    expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toMatch(/^#[0-9a-f]{6}$/);
    expect(hsvToHex(0, 100, 100)).toBe('#ff0000');
    expect(hsvToHex(120, 100, 100)).toBe('#00ff00');
  });

  it('opens an in-app popover, selects curated swatches, accepts hex typing, and closes on Escape', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <ColorPickerPopover
        ariaLabel="Color personalizado del indicador"
        dialogLabel="Selector de color del indicador"
        onChange={onChange}
        value="#4ade80"
      />
    );

    const trigger = screen.getByRole('button', { name: /Color personalizado del indicador/i });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('dialog', { name: /Selector de color del indicador/i })
    ).toBeInTheDocument();

    const cyanSwatch = screen.getByRole('button', { name: /Pick #38bdf8/i });
    await user.click(cyanSwatch);
    expect(onChange).toHaveBeenCalledWith('#38bdf8');

    const hexInput = screen.getByLabelText(/Hex code/i);
    fireEvent.change(hexInput, { target: { value: '#ff66aa' } });
    expect(onChange).toHaveBeenCalledWith('#ff66aa');

    const hueSlider = screen.getByLabelText(/Hue/i);
    fireEvent.change(hueSlider, { target: { value: '270' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.stringMatching(/^#[0-9a-f]{6}$/));

    // Live bilingual switch to es updates internal aria-labels without closing
    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByRole('button', { name: /Elegir #38bdf8/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Código hexadecimal/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Tono/i)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /Colores rápidos/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByLabelText(/Hex code/i)).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: /Selector de color del indicador/i })
    ).not.toBeInTheDocument();
  });
});
