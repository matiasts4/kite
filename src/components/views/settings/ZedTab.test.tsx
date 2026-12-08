import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ZedTab } from './ZedTab';
import { ArgosTab } from './ArgosTab';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  OPERATOR_CONFIG_DEBOUNCE_MS,
  OPERATOR_CONFIG_STORAGE_KEY,
  loadOperatorConfig,
  resetOperatorConfigDebounceForTest,
} from '../../../lib/operator/config/storage';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn().mockResolvedValue({}),
  isTauriEnvironment: vi.fn(() => false),
}));

vi.mock('../../../lib/operator/voice/zedVoice', () => ({
  listAudioInputDevices: vi.fn().mockResolvedValue([]),
  startMicrophoneTest: vi.fn(),
  startTranscriptionTestSession: vi.fn(),
  releaseOperatorCapture: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../lib/operator/ttsNarrator', () => ({
  ttsNarrator: {
    speak: vi.fn(),
    stop: vi.fn(),
    getAvailableVoices: vi.fn().mockResolvedValue([]),
  },
  getAvailableVoices: vi.fn().mockResolvedValue([]),
}));

describe('ZedTab Component Refactoring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests('es');
    resetOperatorConfigDebounceForTest();
  });

  afterEach(() => {
    resetAppLocaleForTests();
    resetOperatorConfigDebounceForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('navigates assistant sections in the shared master-detail', () => {
    render(<ZedTab />);

    expect(screen.getByText(/Operador y Asistente de IA/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Proveedor$/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText(/Canal y Pasarela de Proveedor IA/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^OpenCode Go/ })).toBeInTheDocument();
    expect(screen.queryByText(/Memoria Compartida de Argos/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Identidad y Comportamiento de Argos/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Latencia$/ }));
    expect(screen.getByText(/Rendimiento y Latencia por Proveedor \/ Tarea/i)).toBeInTheDocument();
    expect(screen.queryByText(/Canal y Pasarela de Proveedor IA/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Voz$/ }));
    expect(screen.getByText(/Entrada de Audio y Micrófono del Asistente/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Persona$/ }));
    expect(screen.getByText(/Identidad y Comportamiento de Argos/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Memoria$/ }));
    const memoryTitle = screen.getByText(/Memoria Compartida de Argos/i);
    expect(memoryTitle.closest('.qt-providers-container')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Proveedor$/ }));
    const gateway = screen.getByText(/Canal y Pasarela de Proveedor IA/i);
    expect(gateway.closest('.qt-providers-container')).not.toBeNull();
  });

  it('keeps inputs reactive on every keystroke while debouncing storage and credential persistence', () => {
    vi.useFakeTimers();
    const setItemSpy = vi.spyOn(localStorage, 'setItem');
    render(<ZedTab />);
    setItemSpy.mockClear();

    const accountInput = screen.getByPlaceholderText('Tu Account ID de Cloudflare') as HTMLInputElement;
    fireEvent.change(accountInput, { target: { value: 'acc-1' } });
    fireEvent.change(accountInput, { target: { value: 'acc-12' } });
    fireEvent.change(accountInput, { target: { value: 'acc-123' } });

    expect(accountInput.value).toBe('acc-123');
    expect(setItemSpy).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(OPERATOR_CONFIG_DEBOUNCE_MS);
    });

    const configWrites = setItemSpy.mock.calls.filter(([k]) => k === OPERATOR_CONFIG_STORAGE_KEY);
    expect(configWrites).toHaveLength(1);
    expect(JSON.parse(configWrites[0][1]).cloudflareAccountId).toBe('acc-123');
  });

  it('flushes pending debounced edits immediately on input blur', () => {
    vi.useFakeTimers();
    render(<ZedTab />);

    const accountInput = screen.getByPlaceholderText('Tu Account ID de Cloudflare');
    fireEvent.change(accountInput, { target: { value: 'blur-id-99' } });
    expect(localStorage.getItem(OPERATOR_CONFIG_STORAGE_KEY)).toBeNull();

    fireEvent.blur(accountInput);

    const stored = JSON.parse(localStorage.getItem(OPERATOR_CONFIG_STORAGE_KEY) ?? '{}');
    expect(stored.cloudflareAccountId).toBe('blur-id-99');
  });

  it('flushes pending debounced edits on component unmount so tab or modal close never drops changes', () => {
    vi.useFakeTimers();
    const { unmount } = render(<ZedTab />);

    const tokenInput = screen.getByLabelText('Cloudflare API Token');
    fireEvent.change(tokenInput, { target: { value: 'cf-secret-token' } });
    expect(localStorage.getItem(OPERATOR_CONFIG_STORAGE_KEY)).toBeNull();

    unmount();

    const stored = JSON.parse(localStorage.getItem(OPERATOR_CONFIG_STORAGE_KEY) ?? '{}');
    expect(stored.cloudflareApiToken).toBe('cf-secret-token');
  });

  it('lets the user select among the 8 replacement non-spherical persona figures and preview live states without mounting WebGL canvases in the grid', () => {
    const { container } = render(<ZedTab />);

    fireEvent.click(screen.getByRole('button', { name: /^Persona$/ }));

    const figureGroup = screen.getByRole('group', { name: 'Figura del Asistente' });
    expect(figureGroup).toBeInTheDocument();
    // Grid uses static emblem or cached offscreen snapshots (zero live WebGL canvases mounted in the picker grid)
    expect(figureGroup.querySelectorAll('canvas')).toHaveLength(0);

    const emblemBtn = screen.getByTestId('zed-figure-option-argos-emblem');
    expect(emblemBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('zed-figure-option-optical-aperture')).toBeInTheDocument();
    expect(screen.getByTestId('zed-figure-option-dot-matrix')).toBeInTheDocument();
    expect(screen.getByTestId('zed-figure-option-radial-scope')).toBeInTheDocument();
    expect(screen.getByTestId('zed-figure-option-particle-swarm')).toBeInTheDocument();
    expect(screen.getByTestId('zed-figure-option-acoustic-ribbons')).toBeInTheDocument();
    expect(screen.getByTestId('zed-figure-option-ink-flux')).toBeInTheDocument();
    expect(screen.getByTestId('zed-figure-option-visor-monolith')).toBeInTheDocument();

    const visorBtn = screen.getByTestId('zed-figure-option-visor-monolith');
    expect(visorBtn).toHaveTextContent('Compañero · Gestos');
    fireEvent.click(visorBtn);

    expect(visorBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('zed-orb')).toHaveAttribute('data-figure', 'visor-monolith');

    // Interactive state preview pills drive the single live HeroCard preview
    const speakingPill = screen.getByTestId('argos-figure-preview-state-speaking');
    fireEvent.click(speakingPill);
    expect(speakingPill).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('zed-orb')).toHaveAttribute('data-state', 'speaking');

    const stored = JSON.parse(localStorage.getItem(OPERATOR_CONFIG_STORAGE_KEY) ?? '{}');
    expect(stored.persona?.figure).toBe('visor-monolith');

    // Verify zero Unicode emojis inside the Persona settings view
    const emojiPattern = /\p{Extended_Pictographic}/u;
    expect(emojiPattern.test(container.textContent || '')).toBe(false);
  });

  it('defaults persona name to Argos, migrates legacy Zed/Seth defaults, and preserves custom names (S1.1)', () => {
    expect(ArgosTab).toBe(ZedTab);
    expect(loadOperatorConfig().persona.name).toBe('Argos');

    localStorage.setItem(
      OPERATOR_CONFIG_STORAGE_KEY,
      JSON.stringify({ persona: { name: 'Zed' } })
    );
    expect(loadOperatorConfig().persona.name).toBe('Argos');

    localStorage.setItem(
      OPERATOR_CONFIG_STORAGE_KEY,
      JSON.stringify({ persona: { name: 'Seth' } })
    );
    expect(loadOperatorConfig().persona.name).toBe('Argos');

    localStorage.setItem(
      OPERATOR_CONFIG_STORAGE_KEY,
      JSON.stringify({ persona: { name: 'Atlas' } })
    );
    expect(loadOperatorConfig().persona.name).toBe('Atlas');
  });

  it('persists Antigravity and gemini-4-hydrogen-low across QuotaExceededError cleanup and component remount', () => {
    localStorage.setItem(
      OPERATOR_CONFIG_STORAGE_KEY,
      JSON.stringify({
        activeProvider: 'opencode',
        antigravityModel: 'gemini-4-carbon-low',
      })
    );
    localStorage.setItem('kite.chat.thread.legacy-bloated', 'x'.repeat(250_000));

    const origSetItem = localStorage.setItem.bind(localStorage);
    const setItemSpy = vi
      .spyOn(localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (
          key === OPERATOR_CONFIG_STORAGE_KEY &&
          localStorage.getItem('kite.chat.thread.legacy-bloated') !== null
        ) {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        }
        return origSetItem(key, value);
      });

    try {
      const firstMount = render(<ArgosTab />);
      fireEvent.click(screen.getByRole('button', { name: /^Antigravity/ }));

      expect(localStorage.getItem('kite.chat.thread.legacy-bloated')).toBeNull();
      expect(screen.getByText('Antigravity · gemini-4-carbon-low')).toBeInTheDocument();

      const modelTrigger = screen.getByRole('combobox', { name: 'Modelo de Antigravity' });
      fireEvent.click(modelTrigger);
      fireEvent.click(screen.getByRole('option', { name: /Gemini 4 Hydrogen \(Low\)/i }));

      expect(screen.getByText('Antigravity · gemini-4-hydrogen-low')).toBeInTheDocument();
      expect(loadOperatorConfig()).toEqual(
        expect.objectContaining({
          activeProvider: 'antigravity',
          antigravityModel: 'gemini-4-hydrogen-low',
        })
      );

      firstMount.unmount();

      render(<ArgosTab />);
      expect(screen.getByText('Antigravity · gemini-4-hydrogen-low')).toBeInTheDocument();
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('switches UI copy live between English and Spanish without remounting', () => {
    resetAppLocaleForTests('en');
    render(<ArgosTab />);

    expect(screen.getByText(/AI Operator & Assistant/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Provider$/ })).toBeInTheDocument();
    expect(screen.getByText(/AI Provider Channel & Gateway/i)).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText(/Operador y Asistente de IA/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Proveedor$/ })).toBeInTheDocument();
    expect(screen.getByText(/Canal y Pasarela de Proveedor IA/i)).toBeInTheDocument();
  });
});
