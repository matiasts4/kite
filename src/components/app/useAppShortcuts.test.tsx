import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { useAppShortcuts } from './useAppShortcuts';

const ShortcutHarness: React.FC<{
  settingsOpen: boolean;
  setSettingsOpen: (val: boolean | ((v: boolean) => boolean)) => void;
}> = ({ settingsOpen, setSettingsOpen }) => {
  useAppShortcuts({
    platform: 'windows',
    workMode: 'code',
    setWorkMode: vi.fn(),
    setSidebarVisible: vi.fn(),
    setRightDockVisible: vi.fn(),
    settingsOpen,
    setSettingsOpen,
    isCommandPaletteOpen: false,
    setIsCommandPaletteOpen: vi.fn(),
    isNotificationsOpen: false,
    setIsNotificationsOpen: vi.fn(),
    isUsageModalOpen: false,
    setIsUsageModalOpen: vi.fn(),
    isWhatsNewOpen: false,
    setIsWhatsNewOpen: vi.fn(),
    isArchivedChatsOpen: false,
    setIsArchivedChatsOpen: vi.fn(),
    isSshModalOpen: false,
    setIsSshModalOpen: vi.fn(),
    routinesOpen: false,
    setRoutinesOpen: vi.fn(),
    operatorOpen: false,
    setOperatorOpen: vi.fn(),
  });
  return null;
};

describe('useAppShortcuts back-esc layering', () => {
  it('yields Escape when a Settings inline subview ([data-settings-subview]) is active', () => {
    const setSettingsOpen = vi.fn();
    render(
      <div>
        <ShortcutHarness settingsOpen={true} setSettingsOpen={setSettingsOpen} />
        <section data-settings-tab="plugins" data-settings-subview="installed:google-stitch" />
      </div>
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(setSettingsOpen).not.toHaveBeenCalled();
  });

  it('closes Settings on Escape when no nested dialog or inline subview is active', () => {
    const setSettingsOpen = vi.fn();
    render(
      <div>
        <ShortcutHarness settingsOpen={true} setSettingsOpen={setSettingsOpen} />
        <section data-settings-tab="plugins" />
      </div>
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(setSettingsOpen).toHaveBeenCalledWith(false);
  });
});
