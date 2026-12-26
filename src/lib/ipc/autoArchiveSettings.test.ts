import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockInvokeFlatCommand, mockIsTauriEnvironment } = vi.hoisted(() => ({
  mockInvokeFlatCommand: vi.fn(),
  mockIsTauriEnvironment: vi.fn(),
}));

vi.mock('./core', () => ({
  invokeFlatCommand: mockInvokeFlatCommand,
  isTauriEnvironment: mockIsTauriEnvironment,
}));

import {
  clampAutoArchiveDays,
  getChatAutoArchiveSettings,
  isPresetAutoArchiveDays,
  previewChatAutoArchive,
  runChatAutoArchiveNow,
  setChatAutoArchiveSettings,
  syncAutoArchiveActiveThreads,
} from './autoArchiveSettings';

describe('autoArchiveSettings IPC helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTauriEnvironment.mockReturnValue(true);
    mockInvokeFlatCommand.mockResolvedValue(undefined);
  });

  it('clamps inactive days to 1..=3650 and recognizes standard presets', () => {
    expect(clampAutoArchiveDays(0)).toBe(1);
    expect(clampAutoArchiveDays(-5)).toBe(1);
    expect(clampAutoArchiveDays(10.4)).toBe(10);
    expect(clampAutoArchiveDays(99999)).toBe(3650);
    expect(clampAutoArchiveDays(Number.NaN)).toBe(30);

    expect(isPresetAutoArchiveDays(7)).toBe(true);
    expect(isPresetAutoArchiveDays(30)).toBe(true);
    expect(isPresetAutoArchiveDays(10)).toBe(false);
  });

  it('invokes flat Tauri commands for get, set, preview, and run-now', async () => {
    mockInvokeFlatCommand.mockResolvedValueOnce({ enabled: true, inactiveDays: 10 });
    expect(await getChatAutoArchiveSettings()).toEqual({ enabled: true, inactiveDays: 10 });
    expect(mockInvokeFlatCommand).toHaveBeenCalledWith('get_chat_auto_archive_settings', {});

    mockInvokeFlatCommand.mockResolvedValueOnce({ enabled: true, inactiveDays: 14 });
    expect(await setChatAutoArchiveSettings({ inactiveDays: 14 })).toEqual({
      enabled: true,
      inactiveDays: 14,
    });
    expect(mockInvokeFlatCommand).toHaveBeenCalledWith('set_chat_auto_archive_settings', {
      inactiveDays: 14,
    });

    mockInvokeFlatCommand.mockResolvedValueOnce({
      totalCount: 3,
      sidebarCount: 2,
      agentCount: 1,
      inactiveDays: 14,
    });
    expect(await previewChatAutoArchive({ inactiveDays: 14 })).toEqual({
      totalCount: 3,
      sidebarCount: 2,
      agentCount: 1,
      inactiveDays: 14,
    });
    expect(mockInvokeFlatCommand).toHaveBeenCalledWith('preview_chat_auto_archive', {
      inactiveDays: 14,
    });

    mockInvokeFlatCommand.mockResolvedValueOnce({
      archivedCount: 3,
      sidebarCount: 2,
      agentCount: 1,
      archivedIds: ['t-1', 't-2', 'a-1'],
    });
    expect(await runChatAutoArchiveNow({ inactiveDays: 14 })).toEqual({
      archivedCount: 3,
      sidebarCount: 2,
      agentCount: 1,
      archivedIds: ['t-1', 't-2', 'a-1'],
    });
    expect(mockInvokeFlatCommand).toHaveBeenCalledWith('run_chat_auto_archive_now', {
      inactiveDays: 14,
    });
  });

  it('syncs active thread IDs deduplicated without draft IDs and skips identical repeat calls', () => {
    syncAutoArchiveActiveThreads(['t-b', null, 'draft:new-1', 't-a', 't-b', '  ']);
    expect(mockInvokeFlatCommand).toHaveBeenCalledTimes(1);
    expect(mockInvokeFlatCommand).toHaveBeenCalledWith('set_chat_auto_archive_active_threads', {
      threadIds: ['t-a', 't-b'],
    });

    // Identical set in different order is skipped.
    syncAutoArchiveActiveThreads(['t-a', 't-b']);
    expect(mockInvokeFlatCommand).toHaveBeenCalledTimes(1);

    // Changing set triggers update.
    syncAutoArchiveActiveThreads(['t-c']);
    expect(mockInvokeFlatCommand).toHaveBeenCalledTimes(2);
    expect(mockInvokeFlatCommand).toHaveBeenLastCalledWith(
      'set_chat_auto_archive_active_threads',
      { threadIds: ['t-c'] }
    );
  });
});
