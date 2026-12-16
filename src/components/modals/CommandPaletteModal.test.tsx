import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { CommandPaletteModal } from './CommandPaletteModal';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import {
  registerInstalledMod,
  resetModRegistryForTests,
} from '../../lib/mods/modRegistry';
import { enableMod, resetRegionModsState } from '../../lib/mods/modRuntime';
import { resetModHostStoreForTests } from '../../lib/mods/modHostContext';
import {
  MOD_INTENT_EVENT,
  MOD_RUN_COMMAND_EVENT,
  type ModIntentEventDetail,
} from '../../lib/mods/modIntentDispatcher';
import type { KiteModManifest } from '../../lib/mods/modTypes';
import type { AgentProfile } from '../../types';

const PALETTE_MOD_MANIFEST: KiteModManifest = {
  schemaVersion: 2,
  id: 'quality-palette-mod',
  name: 'Quality Gate Pulse',
  version: '1.0.0',
  description: 'Run verification commands directly from the palette.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['quality', 'tests'],
  iconName: 'activity',
  allowedRegions: ['status-bar'],
  defaultRegion: 'status-bar',
  allowedSlots: ['status-bar', 'command-palette.commands'],
  defaultSlots: ['command-palette.commands'],
  dataSources: ['tasks'],
  dataSlices: ['tasks'],
  widgets: [
    {
      id: 'rerun-gate',
      kind: 'action-bar',
      label: 'Re-run Quality Gate',
      actionLabel: 'Re-run Quality Gate',
      slots: ['command-palette.commands'],
      intent: {
        type: 'command.run',
        commandId: 'quality.rerun',
      },
    },
  ],
};

describe('CommandPaletteModal', () => {
  beforeEach(() => {
    localStorage.clear();
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
  });
  it('renders command palette with commands and agent launch options when open', () => {
    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={vi.fn()}
        platform="windows"
      />
    );

    expect(screen.getByPlaceholderText(/Type a command/)).toBeDefined();
    expect(screen.getByText('Switch to Agent Mode')).toBeDefined();
    expect(screen.getByText('Spawn Antigravity')).toBeDefined();
    expect(screen.getByText('Spawn Claude Code')).toBeDefined();
    expect(screen.getByText('Spawn OpenCode')).toBeDefined();
  });

  it('filters command list when user types query', () => {
    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={vi.fn()}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.change(input, { target: { value: 'terminal' } });

    expect(screen.getByText('Open New Terminal Session')).toBeDefined();
    expect(screen.queryByText('Switch to Agent Mode')).toBeNull();
  });

  it('finds Antigravity when searching "antigravity" or "anti gravity"', () => {
    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={vi.fn()}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.change(input, { target: { value: 'anti gravity' } });

    expect(screen.getByText('Spawn Antigravity')).toBeDefined();
    expect(screen.queryByText('Switch to Agent Mode')).toBeNull();
  });

  it('finds Claude Code when searching "cloud"', () => {
    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={vi.fn()}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.change(input, { target: { value: 'cloud' } });

    expect(screen.getByText('Spawn Claude Code')).toBeDefined();
  });

  it('spawns agent when clicking an agent engine item', () => {
    const onLaunchAgent = vi.fn();
    const onClose = vi.fn();

    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        onLaunchAgent={onLaunchAgent}
        platform="windows"
      />
    );

    const antigravityBtn = screen.getByText('Spawn Antigravity');
    fireEvent.click(antigravityBtn);

    expect(onLaunchAgent).toHaveBeenCalledWith('antigravity', 'Antigravity');
    expect(onClose).toHaveBeenCalled();
  });

  it('supports selecting custom saved agent profiles', () => {
    const onSelectAgent = vi.fn();
    const dummyAgent: AgentProfile = {
      id: 'agent-123',
      name: 'Backend Architect',
      engine: 'claude-code',
      purpose: 'Architecture design',
      avatar: null,
      createdAtUnixMs: Date.now(),
      pinned: true,
      order: 0,
    };

    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={vi.fn()}
        agents={[dummyAgent]}
        onSelectAgent={onSelectAgent}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.change(input, { target: { value: 'Architect' } });

    const agentItem = screen.getByText('Open agent Backend Architect');
    expect(agentItem).toBeDefined();

    fireEvent.click(agentItem);
    expect(onSelectAgent).toHaveBeenCalledWith('agent-123');
  });

  it('navigates with keyboard and executes with Enter', () => {
    const onToggleSidebar = vi.fn();
    const onClose = vi.fn();

    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        onToggleSidebar={onToggleSidebar}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.change(input, { target: { value: 'lateral' } });

    // Press Enter to execute the filtered top command
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onToggleSidebar).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Escape key', () => {
    const onClose = vi.fn();
    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(onClose).toHaveBeenCalled();
  });

  it('appends enabled command-palette.commands mod actions under Mods category and dispatches intent with explicitUserGesture', () => {
    registerInstalledMod(PALETTE_MOD_MANIFEST);
    enableMod(PALETTE_MOD_MANIFEST.id, 'command-palette.commands');

    const onClose = vi.fn();
    const intentEvents: ModIntentEventDetail[] = [];
    const runEvents: Array<Record<string, unknown>> = [];
    const onIntent = (e: Event) => intentEvents.push((e as CustomEvent<ModIntentEventDetail>).detail);
    const onRun = (e: Event) => runEvents.push((e as CustomEvent<Record<string, unknown>>).detail);
    window.addEventListener(MOD_INTENT_EVENT, onIntent);
    window.addEventListener(MOD_RUN_COMMAND_EVENT, onRun);

    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.change(input, { target: { value: 'Quality Gate' } });

    const option = screen.getByRole('option', { name: /Re-run Quality Gate/i });
    expect(option).toHaveTextContent('Mods');

    fireEvent.click(option);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(intentEvents).toHaveLength(1);
    expect(intentEvents[0]).toMatchObject({
      explicitUserGesture: true,
      sourceModId: 'quality-palette-mod',
      intent: { type: 'command.run', commandId: 'quality.rerun' },
    });
    expect(runEvents).toHaveLength(1);
    expect(runEvents[0]).toMatchObject({ commandId: 'quality.rerun', sourceModId: 'quality-palette-mod' });

    window.removeEventListener(MOD_INTENT_EVENT, onIntent);
    window.removeEventListener(MOD_RUN_COMMAND_EVENT, onRun);
  });

  it('includes zero layout-switching commands (L3 invariant)', () => {
    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={vi.fn()}
        platform="windows"
      />
    );

    const input = screen.getByPlaceholderText(/Type a command/);
    fireEvent.change(input, { target: { value: 'switch layout' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('dispatches OPEN_MARKETPLACE_EVENT when selecting Open Layouts & Mods Gallery and switches live between en and es', async () => {
    const { OPEN_MARKETPLACE_EVENT } = await import('../../lib/marketplaceNav');
    const onOpen = vi.fn();
    const onClose = vi.fn();
    window.addEventListener(OPEN_MARKETPLACE_EVENT, onOpen);
    try {
      render(
        <CommandPaletteModal
          isOpen={true}
          onClose={onClose}
          platform="windows"
        />
      );
      const input = screen.getByPlaceholderText(/Type a command/);
      fireEvent.change(input, { target: { value: 'Layouts & Mods' } });
      expect(screen.getByRole('option', { name: /Open Layouts & Mods Gallery/i })).toBeInTheDocument();

      // Switch locale live to Spanish without unmounting
      fireEvent.change(input, { target: { value: '' } });
      act(() => {
        setAppLocale('es');
      });
      const esInput = screen.getByPlaceholderText(/Escribe un comando/);
      fireEvent.change(esInput, { target: { value: 'Abrir Galería' } });
      fireEvent.click(screen.getByRole('option', { name: /Abrir Galería de Layouts y Mods/i }));
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_MARKETPLACE_EVENT, onOpen);
    }
  });

  it('renders theme-aware BrandLogo dark/light asset pairs for engine spawn entries instead of dark-only URLs', () => {
    const { container } = render(
      <CommandPaletteModal
        isOpen={true}
        onClose={vi.fn()}
        platform="windows"
      />
    );

    const lightLogos = Array.from(
      container.querySelectorAll('img.brand-logo--light')
    ) as HTMLImageElement[];
    const darkLogos = Array.from(
      container.querySelectorAll('img.brand-logo--dark')
    ) as HTMLImageElement[];

    expect(lightLogos.length).toBeGreaterThanOrEqual(3);
    expect(darkLogos.length).toBeGreaterThanOrEqual(3);
    expect(lightLogos.every((img) => img.getAttribute('src')?.includes('-onLight.png'))).toBe(true);
    expect(darkLogos.every((img) => img.getAttribute('src')?.includes('-onDark.png'))).toBe(true);
  });
});
