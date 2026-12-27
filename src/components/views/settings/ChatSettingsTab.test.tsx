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
  mockGetAutoArchiveSettings,
  mockSetAutoArchiveSettings,
  mockPreviewAutoArchive,
  mockRunAutoArchiveNow,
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
  mockGetAutoArchiveSettings: vi.fn(),
  mockSetAutoArchiveSettings: vi.fn(),
  mockPreviewAutoArchive: vi.fn(),
  mockRunAutoArchiveNow: vi.fn(),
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

vi.mock('../../../lib/ipc/autoArchiveSettings', () => ({
  DEFAULT_AUTO_ARCHIVE_SETTINGS: { enabled: false, inactiveDays: 30 },
  MIN_AUTO_ARCHIVE_INACTIVE_DAYS: 1,
  MAX_AUTO_ARCHIVE_INACTIVE_DAYS: 3650,
  AUTO_ARCHIVE_DAY_PRESETS: [7, 14, 30, 60, 90],
  clampAutoArchiveDays: (d: number) => Math.max(1, Math.min(3650, Math.round(d))),
  isPresetAutoArchiveDays: (d: number) => [7, 14, 30, 60, 90].includes(d),
  getChatAutoArchiveSettings: mockGetAutoArchiveSettings,
  setChatAutoArchiveSettings: mockSetAutoArchiveSettings,
  previewChatAutoArchive: mockPreviewAutoArchive,
  runChatAutoArchiveNow: mockRunAutoArchiveNow,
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
    mockGetAutoArchiveSettings.mockResolvedValue({
      enabled: false,
      inactiveDays: 30,
    });
    mockSetAutoArchiveSettings.mockImplementation(
      async (patch: { enabled?: boolean; inactiveDays?: number }) => ({
        enabled: patch.enabled ?? true,
        inactiveDays: patch.inactiveDays ?? 30,
      })
    );
    mockPreviewAutoArchive.mockResolvedValue({
      totalCount: 5,
      sidebarCount: 3,
      agentCount: 2,
      inactiveDays: 30,
    });
    mockRunAutoArchiveNow.mockResolvedValue({
      archivedCount: 5,
      sidebarCount: 3,
      agentCount: 2,
      archivedIds: ['t-1', 't-2', 't-3', 'a-1', 'a-2'],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Chat behavior controls in a unified card using SelectMenu and standard segmented indicators (zero radio choice rows)', () => {
    const { container } = render(<ChatSettingsTab />);

    // No legacy stacked radio-card choice rows remain.
    expect(container.querySelectorAll('.settings-choice-row')).toHaveLength(0);
    expect(container.querySelectorAll('.settings-radio-dot')).toHaveLength(0);

    const visibilityRow = screen.getByTestId('chat-tool-visibility-row');
    expect(visibilityRow).toHaveClass('ui-card__row', 'settings-row');
    expect(visibilityRow).toHaveTextContent(/All actions remain visible/i);
    expect(visibilityRow.querySelector('button.select-menu-trigger')).not.toBeNull();

    const queueBtn = screen.getByTestId('chat-followup-queue');
    const steerBtn = screen.getByTestId('chat-followup-steer');
    expect(queueBtn.getAttribute('aria-pressed')).toBe('true');
    expect(queueBtn.querySelector('.ui-segmented__indicator')).not.toBeNull();
    expect(steerBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('chat-followup-row')).toHaveTextContent(/FIFO queue/i);

    const proactiveBtn = screen.getByTestId('agent-ui-mode-proactive');
    const askedBtn = screen.getByTestId('agent-ui-mode-asked');
    const offBtn = screen.getByTestId('agent-ui-mode-off');
    expect(proactiveBtn.getAttribute('aria-pressed')).toBe('true');
    expect(proactiveBtn.querySelector('.ui-segmented__indicator')).not.toBeNull();
    expect(askedBtn.getAttribute('aria-pressed')).toBe('false');
    expect(offBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('chat-agent-ui-row')).toHaveTextContent(/interactive diagrams/i);
  });

  it('switches tool visibility via SelectMenu, and follow-up / Agent UI mode via segmented controls with live descriptions', () => {
    render(<ChatSettingsTab />);

    const visibilityRow = screen.getByTestId('chat-tool-visibility-row');
    fireEvent.click(visibilityRow.querySelector('button.select-menu-trigger')!);
    fireEvent.click(screen.getByRole('option', { name: /Zen Mode/i }));

    expect(mockWriteToolVisibility).toHaveBeenCalledWith('zen');
    expect(visibilityRow).toHaveTextContent(/Intermediate assistant messages stay hidden/i);

    const steerBtn = screen.getByTestId('chat-followup-steer');
    fireEvent.click(steerBtn);

    expect(mockWriteDefaultFollowUp).toHaveBeenCalledWith('steer');
    expect(steerBtn.getAttribute('aria-pressed')).toBe('true');
    expect(steerBtn.querySelector('.ui-segmented__indicator')).not.toBeNull();
    expect(screen.getByTestId('chat-followup-queue').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('chat-followup-row')).toHaveTextContent(/Interrupts the active turn/i);

    const askedBtn = screen.getByTestId('agent-ui-mode-asked');
    fireEvent.click(askedBtn);
    expect(mockSetAgentUiMode).toHaveBeenCalledWith('asked');
    expect(askedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(askedBtn.querySelector('.ui-segmented__indicator')).not.toBeNull();
    expect(screen.getByTestId('agent-ui-mode-proactive').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('chat-agent-ui-row')).toHaveTextContent(/explicitly ask/i);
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

  it('hydrates auto-archive disabled by default, previews on enable, supports custom days without auto-sweeping, and runs Archive now explicitly', async () => {
    const onOpenArchivedChats = vi.fn();
    render(<ChatSettingsTab onOpenArchivedChats={onOpenArchivedChats} />);

    const toggle = screen.getByTestId('auto-archive-enabled-switch');
    await waitFor(() => {
      expect(mockGetAutoArchiveSettings).toHaveBeenCalledTimes(1);
      expect(toggle.getAttribute('aria-checked')).toBe('false');
    });
    expect(screen.queryByTestId('auto-archive-days-row')).not.toBeInTheDocument();
    expect(screen.queryByTestId('auto-archive-run-now-btn')).not.toBeInTheDocument();

    // Archived chats button is reachable even when auto-archive is off.
    fireEvent.click(screen.getByTestId('auto-archive-open-modal-btn'));
    expect(onOpenArchivedChats).toHaveBeenCalledTimes(1);

    // Enabling saves rule and fetches live preview without running a sweep.
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(mockSetAutoArchiveSettings).toHaveBeenCalledWith({ enabled: true });
      expect(mockPreviewAutoArchive).toHaveBeenCalledWith({ inactiveDays: 30 });
      expect(screen.getByTestId('auto-archive-preview-copy')).toHaveTextContent(
        '5 inactive chats match right now (3 sidebar · 2 agents).'
      );
    });
    expect(mockRunAutoArchiveNow).not.toHaveBeenCalled();

    // Switch to Custom and commit 10 days -> persists + updates preview, still no auto-sweep.
    mockSetAutoArchiveSettings.mockResolvedValueOnce({ enabled: true, inactiveDays: 10 });
    mockPreviewAutoArchive.mockResolvedValueOnce({
      totalCount: 2,
      sidebarCount: 2,
      agentCount: 0,
      inactiveDays: 10,
    });
    const daysRow = screen.getByTestId('auto-archive-days-row');
    fireEvent.click(daysRow.querySelector('button')!);
    fireEvent.click(screen.getByText('Custom…'));

    const customInput = screen.getByTestId('auto-archive-custom-days-input');
    fireEvent.change(customInput, { target: { value: '10' } });
    fireEvent.blur(customInput);

    await waitFor(() => {
      expect(mockSetAutoArchiveSettings).toHaveBeenCalledWith({ inactiveDays: 10 });
      expect(mockPreviewAutoArchive).toHaveBeenCalledWith({ inactiveDays: 10 });
      expect(screen.getByTestId('auto-archive-preview-copy')).toHaveTextContent(
        '2 inactive chats match right now.'
      );
    });
    expect(mockRunAutoArchiveNow).not.toHaveBeenCalled();

    // Clicking "Archive now" triggers sweep explicitly and dispatches kite:threads-changed.
    mockPreviewAutoArchive.mockResolvedValueOnce({
      totalCount: 0,
      sidebarCount: 0,
      agentCount: 0,
      inactiveDays: 10,
    });
    const threadsChangedSpy = vi.fn();
    window.addEventListener('kite:threads-changed', threadsChangedSpy);
    fireEvent.click(screen.getByTestId('auto-archive-run-now-btn'));

    await waitFor(() => {
      expect(mockRunAutoArchiveNow).toHaveBeenCalledWith({ inactiveDays: 10 });
      expect(threadsChangedSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('auto-archive-status')).toHaveTextContent(
        'Archived 5 inactive chats.'
      );
      expect(screen.getByTestId('auto-archive-run-now-btn')).toBeDisabled();
    });
    window.removeEventListener('kite:threads-changed', threadsChangedSpy);
  });
});
