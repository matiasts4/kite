import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { KiteModManifest } from '../../../lib/mods/modTypes';
import type { QuickNoteItem } from '../../../lib/ipc/quickNotes';
import { QuickNotesMod } from './QuickNotesMod';
import { resetQuickNotesStoreForTests } from './quickNotesStore';

const mockListQuickNotes = vi.fn();
const mockCreateQuickNote = vi.fn();
const mockUpdateQuickNote = vi.fn();
const mockDeleteQuickNote = vi.fn();
const mockDispatchQuickNote = vi.fn();

vi.mock('../../../lib/ipc/quickNotes', () => ({
  listQuickNotes: (...args: unknown[]) => mockListQuickNotes(...args),
  createQuickNote: (...args: unknown[]) => mockCreateQuickNote(...args),
  updateQuickNote: (...args: unknown[]) => mockUpdateQuickNote(...args),
  deleteQuickNote: (...args: unknown[]) => mockDeleteQuickNote(...args),
  dispatchQuickNote: (...args: unknown[]) => mockDispatchQuickNote(...args),
}));

const MANIFEST: KiteModManifest = {
  schemaVersion: 3,
  id: 'quick-notes',
  name: 'Quick Notes & Ideas',
  version: '1.1.0',
  description: 'Fast idea inbox.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  tags: ['notes', 'ideas'],
  runtimeKind: 'declarative',
  iconName: 'notebook-pen',
  allowedRegions: ['right-dock', 'sidebar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['titlebar.pill', 'right-dock'],
  defaultSlots: ['titlebar.pill', 'right-dock'],
  dataSources: ['agents', 'threads'],
  widgets: [],
};

const EMPTY_DATA = {
  threads: [],
  agents: [],
  asks: [],
  ports: [],
  git: { branch: 'main', dirty: false, ahead: 0, behind: 0, changedCount: 0, worktrees: [] },
  scripts: [],
  prompts: [],
  mcp: { readyCount: 0, totalCount: 0, errorCount: 0, needsConfigCount: 0, servers: [] },
  context: { occupancyPct: 0, savedPct: 0, cacheHits: 0, ccrEntries: 0 },
  quotas: { providers: [] },
  session: { activeThreadId: null, activeWorkspaceId: null, mode: 'thread' as const },
};

function makeNote(overrides: Partial<QuickNoteItem> = {}): QuickNoteItem {
  return {
    id: 'qn-1',
    title: 'Improve queued messages UI',
    text: 'Improve queued messages UI',
    workspaceId: 'ws-kite',
    targetAgent: 'evolution-architect',
    status: 'open',
    source: 'desktop',
    createdAtUnixMs: Date.now() - 60_000,
    updatedAtUnixMs: Date.now() - 60_000,
    ...overrides,
  };
}

describe('QuickNotesMod', () => {
  beforeEach(() => {
    resetQuickNotesStoreForTests();
    vi.clearAllMocks();
    mockListQuickNotes.mockResolvedValue({
      modInstalled: true,
      notes: [makeNote()],
      counts: { open: 1, investigating: 0, suggested: 0, done: 0, archived: 0, total: 1 },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('loads notes, creates a new note with selected target, dispatches to Evolution, and deletes', async () => {
    const createdNote = makeNote({
      id: 'qn-2',
      title: 'Refine mobile top bar',
      text: 'Refine mobile top bar',
      targetAgent: 'argos',
    });
    mockCreateQuickNote.mockResolvedValue({ note: createdNote });
    mockDispatchQuickNote.mockResolvedValue({
      note: makeNote({
        id: 'qn-1',
        status: 'investigating',
        linkedAgentId: 'evo-1',
        linkedThreadId: 'thr-1',
      }),
      dispatched: true,
      agentId: 'evo-1',
      agentName: 'Evolution Architect',
      threadId: 'thr-1',
    });
    mockDeleteQuickNote.mockResolvedValue({ deleted: true, id: 'qn-2' });

    render(
      <QuickNotesMod
        manifest={MANIFEST}
        region="right-dock"
        slot="titlebar.pill"
        data={EMPTY_DATA as never}
        workspaceId="ws-kite"
        onAction={vi.fn()}
      />
    );

    expect(await screen.findByTestId('quick-note-item-qn-1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('quick-notes-target-argos'));
    const input = screen.getByTestId('quick-notes-input');
    fireEvent.change(input, { target: { value: 'Refine mobile top bar' } });
    fireEvent.submit(screen.getByTestId('quick-notes-form'));

    await waitFor(() => {
      expect(mockCreateQuickNote).toHaveBeenCalledWith({
        text: 'Refine mobile top bar',
        workspaceId: 'ws-kite',
        targetAgent: 'argos',
        source: 'desktop',
      });
    });

    expect(await screen.findByTestId('quick-note-item-qn-2')).toBeTruthy();

    fireEvent.click(screen.getByTestId('quick-note-delete-qn-2'));
    await waitFor(() => {
      expect(mockDeleteQuickNote).toHaveBeenCalledWith('qn-2');
      expect(screen.queryByTestId('quick-note-item-qn-2')).toBeNull();
    });

    fireEvent.click(screen.getByTestId('quick-note-dispatch-evo-qn-1'));
    await waitFor(() => {
      expect(mockDispatchQuickNote).toHaveBeenCalledWith('qn-1', 'evolution-architect');
      expect(screen.getByTestId('quick-notes-banner')).toBeTruthy();
    });
  });

  it('marks a note as done via updateQuickNote', async () => {
    mockUpdateQuickNote.mockResolvedValue({
      note: makeNote({ id: 'qn-1', status: 'done' }),
    });

    render(
      <QuickNotesMod
        manifest={MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={EMPTY_DATA as never}
        workspaceId="ws-kite"
        onAction={vi.fn()}
      />
    );

    expect(await screen.findByTestId('quick-note-item-qn-1')).toBeTruthy();
    fireEvent.click(screen.getByTestId('quick-note-done-qn-1'));

    await waitFor(() => {
      expect(mockUpdateQuickNote).toHaveBeenCalledWith({ id: 'qn-1', status: 'done' });
    });
  });

  it('toggles workspace scope chip and supports Enter-to-capture without Shift+Enter submit', async () => {
    mockCreateQuickNote.mockResolvedValue({
      note: makeNote({ id: 'qn-3', text: 'Global idea', workspaceId: null, targetAgent: null }),
    });

    render(
      <QuickNotesMod
        manifest={MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={EMPTY_DATA as never}
        workspaceId="ws-kite"
        onAction={vi.fn()}
      />
    );

    expect(await screen.findByTestId('quick-note-item-qn-1')).toBeTruthy();
    const scopeChip = screen.getByTestId('quick-notes-scope-chip');
    expect(scopeChip.textContent).toBe('kite');

    fireEvent.click(scopeChip);
    expect(scopeChip.textContent).toBe('All');

    const input = screen.getByTestId('quick-notes-input');
    fireEvent.change(input, { target: { value: 'Global idea' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(mockCreateQuickNote).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    await waitFor(() => {
      expect(mockCreateQuickNote).toHaveBeenCalledWith({
        text: 'Global idea',
        workspaceId: null,
        targetAgent: null,
        source: 'desktop',
      });
    });
  });

  it('renders compact sidebar capture widget and submits a note', async () => {
    mockCreateQuickNote.mockResolvedValue({
      note: makeNote({ id: 'qn-4', text: 'Sidebar idea', targetAgent: null }),
    });

    render(
      <QuickNotesMod
        manifest={MANIFEST}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={EMPTY_DATA as never}
        workspaceId="ws-kite"
        onAction={vi.fn()}
      />
    );

    expect(await screen.findByTestId('mod-quick-notes-sidebar')).toBeTruthy();
    const input = screen.getByTestId('quick-notes-sidebar-input');
    fireEvent.change(input, { target: { value: 'Sidebar idea' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(mockCreateQuickNote).toHaveBeenCalledWith({
        text: 'Sidebar idea',
        workspaceId: 'ws-kite',
        targetAgent: null,
        source: 'desktop',
      });
    });
  });

  it('renders compact status-bar pill and invokes onOpenInDock', async () => {
    const onOpenInDock = vi.fn();

    render(
      <QuickNotesMod
        manifest={MANIFEST}
        region="status-bar"
        slot="status-bar"
        data={EMPTY_DATA as never}
        workspaceId="ws-kite"
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );

    const pill = await screen.findByTestId('mod-quick-notes-statusbar');
    expect(pill.textContent).toContain('Notes');
    expect(pill.textContent).toContain('1');
    fireEvent.click(pill);
    expect(onOpenInDock).toHaveBeenCalledTimes(1);
  });
});
