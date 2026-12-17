import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { publishModHostSlice } from '../../lib/mods/modHostContext';
import type { AgentProfile, Workspace } from '../../types';
import { OmniSearchModal } from './OmniSearchModal';

const WORKSPACES: Workspace[] = [
  {
    id: 'ws-kite',
    displayName: 'Kite Code',
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 2,
    pinned: true,
    available: true,
  },
];

const THREADS = [
  {
    id: 't-1',
    title: 'Fix gRPC screenshot codec',
    workspaceId: 'ws-kite',
    snippet: 'Protobuf frame decoder for EmulatorController',
  },
];

const AGENTS: AgentProfile[] = [
  {
    id: 'ag-1',
    name: 'Argos Reviewer',
    engine: 'gemini',
    purpose: 'Adversarial PR audits',
    avatar: null,
    createdAtUnixMs: 1,
    pinned: false,
    order: 0,
  },
];

describe('OmniSearchModal', () => {
  afterEach(() => {
    publishModHostSlice('oddSpecs', []);
  });

  it('searches across workspaces, threads, ODD specs, agents, and live files with tab filters and keyboard jump', async () => {
    publishModHostSlice('oddSpecs', [
      {
        id: 'spec-1',
        slug: 'flagship-mods',
        title: 'Flagship Studio Mods',
        relativePath: 'odd/tasks/flagship-mods.md',
        totalTasks: 6,
        completedTasks: 2,
        pendingTasks: 4,
        progressPct: 33,
      },
    ]);

    const onClose = vi.fn();
    const onSelectThread = vi.fn();
    const onOpenFile = vi.fn();
    const searchFiles = vi.fn(async (q: string) =>
      q.toLowerCase().includes('grpc')
        ? [{ path: 'src-tauri/src/android_grpc_stream.rs', line: 42, snippet: 'streamScreenshot' }]
        : []
    );

    render(
      <OmniSearchModal
        isOpen
        onClose={onClose}
        activeWorkspaceId="ws-kite"
        workspaces={WORKSPACES}
        threads={THREADS}
        agents={AGENTS}
        searchFiles={searchFiles}
        onSelectThread={onSelectThread}
        onOpenFile={onOpenFile}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Global OmniSearch' });
    expect(dialog).toBeTruthy();

    // Filter to Specs tab and verify ODD spec is shown
    fireEvent.click(screen.getByRole('tab', { name: /Specs/i }));
    expect(screen.getByText('Flagship Studio Mods')).toBeTruthy();

    // Back to All tab and search for "grpc"
    fireEvent.click(screen.getByRole('tab', { name: /All/i }));
    const input = screen.getByLabelText('Search across Kite');
    fireEvent.change(input, { target: { value: 'grpc' } });

    await waitFor(() => {
      expect(searchFiles).toHaveBeenCalledWith('grpc', 'ws-kite');
    });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /android_grpc_stream\.rs:42/i })).toBeTruthy();
    });

    // Keyboard Enter selects first item (file match has score 70 vs thread 60)
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onOpenFile).toHaveBeenCalledWith(
      'src-tauri/src/android_grpc_stream.rs',
      'ws-kite',
      42
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape key', () => {
    const onClose = vi.fn();
    render(
      <OmniSearchModal
        isOpen
        onClose={onClose}
        workspaces={WORKSPACES}
        threads={THREADS}
        agents={AGENTS}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Global OmniSearch' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
