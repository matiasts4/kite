import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  mockReadToolVisibility,
  mockWriteToolVisibility,
  mockReadDefaultFollowUp,
  mockWriteDefaultFollowUp,
  mockGetCachedAgentUiMode,
  mockGetAgentUiMode,
  mockSetAgentUiMode,
  mockGetCompactionSettings,
  mockSetCompactionSettings,
} = vi.hoisted(() => ({
  mockReadToolVisibility: vi.fn(),
  mockWriteToolVisibility: vi.fn(),
  mockReadDefaultFollowUp: vi.fn(),
  mockWriteDefaultFollowUp: vi.fn(),
  mockGetCachedAgentUiMode: vi.fn(),
  mockGetAgentUiMode: vi.fn(),
  mockSetAgentUiMode: vi.fn(),
  mockGetCompactionSettings: vi.fn(),
  mockSetCompactionSettings: vi.fn(),
}));

vi.mock('../chat/toolVisibility', () => ({
  readToolVisibility: mockReadToolVisibility,
  writeToolVisibility: mockWriteToolVisibility,
}));

vi.mock('../chat/composerPrimaryAction', () => ({
  readDefaultFollowUp: mockReadDefaultFollowUp,
  writeDefaultFollowUp: mockWriteDefaultFollowUp,
}));

vi.mock('../../../lib/surfaces/surfaceIpc', () => ({
  getCachedAgentUiMode: mockGetCachedAgentUiMode,
  getAgentUiMode: mockGetAgentUiMode,
  setAgentUiMode: mockSetAgentUiMode,
}));

vi.mock('../../../lib/ipc/compactionSettings', () => ({
  DEFAULT_COMPACTION_SETTINGS: {
    autoCompactionEnabled: true,
    autoCompactionThresholdTokens: 200_000,
    autoCompactionThresholdPercent: 80,
    idleCompactionEnabled: false,
    backgroundCompactionEnabled: false,
  },
  getCompactionSettings: mockGetCompactionSettings,
  setCompactionSettings: mockSetCompactionSettings,
}));

import { ChatSettingsTab } from './ChatSettingsTab';

describe('ChatSettingsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadToolVisibility.mockReturnValue('show-all');
    mockReadDefaultFollowUp.mockReturnValue('queue');
    mockGetCachedAgentUiMode.mockReturnValue('proactive');
    mockGetAgentUiMode.mockResolvedValue('proactive');
    mockSetAgentUiMode.mockImplementation(async (m: string) => m);
    mockGetCompactionSettings.mockResolvedValue({
      autoCompactionEnabled: true,
      autoCompactionThresholdTokens: 200_000,
      autoCompactionThresholdPercent: 80,
      idleCompactionEnabled: false,
      backgroundCompactionEnabled: true,
    });
    mockSetCompactionSettings.mockImplementation(
      async (patch: Record<string, boolean | number>) => ({
        autoCompactionEnabled: (patch.autoCompactionEnabled as boolean | undefined) ?? true,
        autoCompactionThresholdTokens:
          (patch.autoCompactionThresholdTokens as number | undefined) ?? 200_000,
        autoCompactionThresholdPercent:
          (patch.autoCompactionThresholdPercent as number | undefined) ?? 80,
        idleCompactionEnabled: (patch.idleCompactionEnabled as boolean | undefined) ?? false,
        backgroundCompactionEnabled:
          (patch.backgroundCompactionEnabled as boolean | undefined) ?? true,
      })
    );
  });

  afterEach(() => {
    cleanup();
  });

  it('renders all three radiogroups with accessible radio rows and neutral selection state', () => {
    render(<ChatSettingsTab />);

    const groups = screen.getAllByRole('radiogroup');
    expect(groups).toHaveLength(3);

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(9);

    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(radios[0].classList.contains('settings-choice-row')).toBe(true);
    expect(radios[0].classList.contains('is-selected')).toBe(true);
    expect(radios[0].querySelector('.settings-radio-dot')?.classList.contains('is-selected')).toBe(true);

    expect(radios[1].getAttribute('aria-checked')).toBe('false');
    expect(radios[1].classList.contains('is-selected')).toBe(false);
    expect(radios[1].querySelector('.settings-radio-dot')?.classList.contains('is-selected')).toBe(false);

    expect(radios[4].getAttribute('aria-checked')).toBe('true');
    expect(radios[4].classList.contains('is-selected')).toBe(true);
    expect(radios[5].getAttribute('aria-checked')).toBe('false');

    expect(screen.getByTestId('agent-ui-mode-proactive').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('agent-ui-mode-asked').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('agent-ui-mode-off').getAttribute('aria-checked')).toBe('false');
  });

  it('switches tool visibility, follow-up mode, and Agent UI mode when radio rows are clicked', () => {
    render(<ChatSettingsTab />);

    const radios = screen.getAllByRole('radio');
    fireEvent.click(radios[3]);

    expect(mockWriteToolVisibility).toHaveBeenCalledWith('zen');
    expect(radios[3].getAttribute('aria-checked')).toBe('true');
    expect(radios[3].classList.contains('is-selected')).toBe(true);
    expect(radios[3].querySelector('.settings-radio-dot')?.classList.contains('is-selected')).toBe(true);
    expect(radios[0].getAttribute('aria-checked')).toBe('false');
    expect(radios[0].classList.contains('is-selected')).toBe(false);

    fireEvent.click(radios[5]);

    expect(mockWriteDefaultFollowUp).toHaveBeenCalledWith('steer');
    expect(radios[5].getAttribute('aria-checked')).toBe('true');
    expect(radios[5].classList.contains('is-selected')).toBe(true);
    expect(radios[4].getAttribute('aria-checked')).toBe('false');
    expect(radios[4].classList.contains('is-selected')).toBe(false);

    const askedRadio = screen.getByTestId('agent-ui-mode-asked');
    fireEvent.click(askedRadio);
    expect(mockSetAgentUiMode).toHaveBeenCalledWith('asked');
    expect(askedRadio.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('agent-ui-mode-proactive').getAttribute('aria-checked')).toBe('false');
  });

  it('hydrates and persists idle and background compaction switches with multi-provider TTL copy', async () => {
    render(<ChatSettingsTab />);

    expect(
      screen.getByText(/Deterministically compacts idle chats.*0 LLM tokens.*Antigravity\/Codex/i)
    ).toBeInTheDocument();

    const idleSwitch = screen.getByTestId('compaction-idle-switch');
    const bgSwitch = screen.getByTestId('compaction-background-switch');

    await waitFor(() => {
      expect(mockGetCompactionSettings).toHaveBeenCalledTimes(1);
      expect(idleSwitch.getAttribute('aria-checked')).toBe('false');
      expect(bgSwitch.getAttribute('aria-checked')).toBe('true');
    });

    fireEvent.click(idleSwitch);
    expect(idleSwitch.getAttribute('aria-checked')).toBe('true');
    expect(mockSetCompactionSettings).toHaveBeenCalledWith({ idleCompactionEnabled: true });

    fireEvent.click(bgSwitch);
    expect(bgSwitch.getAttribute('aria-checked')).toBe('false');
    expect(mockSetCompactionSettings).toHaveBeenCalledWith({ backgroundCompactionEnabled: false });
  });

  it('hydrates and toggles smart auto-compaction switch and threshold preset row', async () => {
    render(<ChatSettingsTab />);

    const autoSwitch = screen.getByTestId('compaction-auto-switch');
    await waitFor(() => {
      expect(autoSwitch.getAttribute('aria-checked')).toBe('true');
      expect(screen.getByTestId('compaction-auto-threshold-row')).toBeInTheDocument();
    });

    fireEvent.click(autoSwitch);
    expect(autoSwitch.getAttribute('aria-checked')).toBe('false');
    expect(mockSetCompactionSettings).toHaveBeenCalledWith({ autoCompactionEnabled: false });
    expect(screen.queryByTestId('compaction-auto-threshold-row')).not.toBeInTheDocument();
  });
});
