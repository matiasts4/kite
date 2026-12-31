import { createElement, useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n/core';
import { SingleThreadPane } from './SingleThreadPane';
import { setApprovalPlacement } from './approvalPlacement';
import { toast } from '../../../lib/toast';
import { composeRewoundPrompt, changedFilesForTurn } from './pane/threadTurnHelpers';
import {
  consumePendingDiffPreview,
  OPEN_RIGHT_DOCK_DIFFS_EVENT,
  type DiffPreviewRequest,
} from '../../../lib/diffPreviewNav';
import type { ExtendedChatThread } from './types';
import type { ChatItem, SubagentRun } from '../../../types';

vi.mock('../../../lib/toast', () => ({ toast: { error: vi.fn() } }));

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  return {
    ...actual,
    invokeCommand: vi.fn().mockResolvedValue(null),
    addWorkspaceByPath: vi.fn().mockResolvedValue(null),
    listWorkspaceBranches: vi.fn().mockResolvedValue({ branches: ['main', 'feat-x'], current: 'main' }),
    switchWorkspaceBranch: vi.fn().mockResolvedValue({ branches: ['main', 'feat-x'], current: 'feat-x' }),
    createWorkspaceBranch: vi.fn().mockResolvedValue({ branches: ['main', 'feat-x', 'new-b'], current: 'new-b' }),
    listConnections: vi.fn().mockResolvedValue([]),
  };
});

function createThread(partial: Partial<ExtendedChatThread> = {}): ExtendedChatThread {
  return {
    schemaVersion: 1,
    revision: '1',
    id: 'thread-1',
    profileId: null,
    provider: 'claude',
    title: 'Test Thread',
    items: [],
    mode: 'acceptEdits',
    plan: false,
    model: null,
    status: 'idle',
    usage: { inputTokens: 10, outputTokens: 20, costUsd: 0 },
    workspaceId: 'ws-1',
    pinned: false,
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 1000,
    ...partial,
  };
}

describe('SingleThreadPane component', () => {
  const defaultProps = {
    workspaceId: 'ws-1',
    workspaceName: 'Test Workspace',
    workspaces: [{ id: 'ws-1', name: 'Test Workspace' }],
    isFocused: true,
    isMulti: false,
    running: false,
    prompt: '',
    attachments: [],
    liveRunsCount: 0,
    dynamicModels: [],
    editingTitleId: null,
    titleInput: '',
    onFocus: vi.fn(),
    onClosePane: vi.fn(),
    onNewThread: vi.fn(),
    onStartRename: vi.fn(),
    onSaveRename: vi.fn(),
    onChangeTitleInput: vi.fn(),
    onCancelRename: vi.fn(),
    onChangePrompt: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    onPickAttachments: vi.fn(),
    onStageFiles: vi.fn(),
    onStagePaths: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onUpdateConfig: vi.fn(),
    onApprovalDecision: vi.fn(),
  };

  it('renders header, draft hero, and composer when empty', () => {
    const thread = createThread();
    render(createElement(SingleThreadPane, { thread, ...defaultProps }));

    const header = screen.getByRole('toolbar', { name: 'Thread header' });
    expect(header).toBeInTheDocument();
    expect(screen.getAllByText('Test Workspace').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Test Thread')).toBeInTheDocument();
  });

  it('renders safely when a persisted thread is missing the items array', () => {
    const thread = {
      ...createThread({ id: 'parent-done-missing-items', title: 'Completed Thread' }),
      items: undefined as unknown as ChatItem[],
    };
    render(createElement(SingleThreadPane, { thread, ...defaultProps }));

    expect(screen.getByRole('toolbar', { name: 'Thread header' })).toBeInTheDocument();
    expect(screen.getByText('Completed Thread')).toBeInTheDocument();
  });

  it('places the side-panel toggle rightmost in thread header without a New thread button', () => {
    const thread = createThread();
    const onToggle = vi.fn();
    window.addEventListener('kite:toggle-right-dock', onToggle);
    try {
      const { container } = render(createElement(SingleThreadPane, { thread, ...defaultProps }));

      expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
      const trailing = container.querySelector('.chat-thread-header__trailing');
      const toggleBtn = screen.getByTestId('side-panel-toggle');
      expect(trailing?.contains(toggleBtn)).toBe(true);
      expect(trailing?.lastElementChild).toBe(toggleBtn);

      fireEvent.click(toggleBtn);
      expect(onToggle).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('kite:toggle-right-dock', onToggle);
    }
  });

  it('allows clicking title to start renaming', () => {
    const onStartRename = vi.fn();
    const thread = createThread({ id: 'thread-42', title: 'Renamable Title' });
    render(createElement(SingleThreadPane, { thread, ...defaultProps, onStartRename }));

    const titleWrap = screen.getByTitle('Click to rename chat');
    fireEvent.click(titleWrap);
    expect(onStartRename).toHaveBeenCalledWith('thread-42', 'Renamable Title');
  });

  it('renders rename input when editingTitleId matches', () => {
    const onChangeTitleInput = vi.fn();
    const onSaveRename = vi.fn();
    const thread = createThread({ id: 'thread-42', title: 'Renamable Title' });
    render(
      createElement(SingleThreadPane, {
        thread,
        ...defaultProps,
        editingTitleId: 'thread-42',
        titleInput: 'New Title Draft',
        onChangeTitleInput,
        onSaveRename,
      })
    );

    const input = screen.getByDisplayValue('New Title Draft');
    fireEvent.change(input, { target: { value: 'Changed Title' } });
    expect(onChangeTitleInput).toHaveBeenCalledWith('Changed Title');

    fireEvent.click(screen.getByTitle('Save title'));
    expect(onSaveRename).toHaveBeenCalled();
  });

  it('renders header Regenerate title button with spin state, manual-lock tooltip, and shimmer class', () => {
    const onRegenerateTitle = vi.fn();
    const persisted = createThread({ id: 'thread-42', title: 'Smart Title', titleOrigin: 'user' });
    const view = render(
      createElement(SingleThreadPane, {
        thread: persisted,
        ...defaultProps,
        onRegenerateTitle,
        regeneratingTitle: false,
        titleRecentlyUpdated: true,
      }),
    );

    const regenBtn = screen.getByRole('button', { name: 'Regenerate title' });
    expect(regenBtn).toBeEnabled();
    expect(regenBtn).toHaveAttribute('title', 'Regenerate title (manual title is pinned)');
    expect(regenBtn.querySelector('svg')).not.toHaveClass('animate-spin');
    expect(screen.getByText('Smart Title')).toHaveClass('chat-thread-header__title-text--updated');

    fireEvent.click(regenBtn);
    expect(onRegenerateTitle).toHaveBeenCalledTimes(1);
    expect(onRegenerateTitle).toHaveBeenCalledWith('thread-42');

    onRegenerateTitle.mockClear();
    view.rerender(
      createElement(SingleThreadPane, {
        thread: createThread({ id: 'thread-42', title: 'Smart Title', titleOrigin: 'llm' }),
        ...defaultProps,
        onRegenerateTitle,
        regeneratingTitle: true,
        titleRecentlyUpdated: false,
      }),
    );
    const pendingBtn = screen.getByRole('button', { name: 'Regenerate title' });
    expect(pendingBtn).toBeDisabled();
    expect(pendingBtn).toHaveAttribute('title', 'Regenerate title');
    expect(pendingBtn.querySelector('svg')).toHaveClass('animate-spin');
    fireEvent.click(pendingBtn);
    expect(onRegenerateTitle).not.toHaveBeenCalled();

    // Ephemeral draft omits header Regenerate title button
    view.rerender(
      createElement(SingleThreadPane, {
        thread: createThread({ id: 'draft-1', title: 'New Chat' }),
        ...defaultProps,
        onRegenerateTitle,
      }),
    );
    expect(screen.queryByRole('button', { name: 'Regenerate title' })).not.toBeInTheDocument();
  });

  it('opens Diffs focused on turn changes when clicking Open diff or a file row', () => {
    const listener = vi.fn();
    const onEvent = (e: Event) => listener((e as CustomEvent<DiffPreviewRequest>).detail);
    window.addEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, onEvent);

    const thread = createThread({
      items: [
        {
          id: 'u1',
          kind: 'user',
          text: 'Edit README',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1,
          attachments: [],
        },
        {
          id: 't1',
          kind: 'tool',
          text: '',
          title: 'Edit README.md',
          detail: null,
          status: 'completed',
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 2,
          attachments: [],
          toolKind: 'fileChange',
          filePath: 'C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\README.md',
          addedLines: 2,
          removedLines: 2,
        },
      ],
    });

    const { container } = render(createElement(SingleThreadPane, { thread, ...defaultProps }));

    const hud = screen.getByTestId('thread-hud');
    const card = screen.getByRole('region', { name: '1 changed file' });
    const composerMain = container.querySelector('[data-slot="composer-main"]');
    expect(composerMain).not.toBeNull();
    expect(hud.contains(card)).toBe(true);
    expect(container.querySelector('.kite-composer-shell')?.contains(card)).toBe(false);
    expect(card.compareDocumentPosition(composerMain!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(within(card).getByRole('button', { name: 'Open diff' }));
    expect(listener).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      workspaceName: 'Test Workspace',
      focusPaths: ['C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\README.md'],
    });

    expect(within(card).queryByRole('button', { name: /README\.md/i })).not.toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Expand changed files' }));
    fireEvent.click(within(card).getByRole('button', { name: /README\.md/i }));
    expect(listener).toHaveBeenLastCalledWith({
      workspaceId: 'ws-1',
      workspaceName: 'Test Workspace',
      focusPaths: ['C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\README.md'],
      selectedPath: 'C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\README.md',
    });

    consumePendingDiffPreview();
    window.removeEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, onEvent);
  });

  it('renders ChangedFilesCard with combined parent and subagent files in SingleThreadPane', () => {
    const listener = vi.fn();
    const onEvent = (e: Event) => listener((e as CustomEvent<DiffPreviewRequest>).detail);
    window.addEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, onEvent);

    const thread = createThread({
      items: [
        {
          id: 'u1',
          kind: 'user',
          text: 'Update via subagent',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 100,
          attachments: [],
        },
        {
          id: 'sub-call-1',
          kind: 'tool',
          toolKind: 'subagent',
          title: 'Frontend Worker',
          text: '',
          detail: null,
          status: 'completed',
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 110,
          attachments: [],
          subagentMeta: {
            subagentId: 'sub-1',
            childThreadId: 'child-1',
            action: 'spawn',
            role: 'Frontend Worker',
            status: 'completed',
            stepCount: 2,
          },
        },
      ],
      subagentRuns: [
        {
          subagentId: 'sub-1',
          parentThreadId: 'thread-1',
          parentToolCallId: 'sub-call-1',
          childThreadId: 'child-1',
          role: 'Frontend Worker',
          status: 'completed',
          stepCount: 2,
          items: [],
          changedFilesSummary: {
            filesCount: 2,
            addedLines: 9,
            removedLines: 2,
            paths: ['src/one.ts', 'src/two.ts'],
            files: [
              { path: 'src/one.ts', additions: 4, deletions: 1 },
              { path: 'src/two.ts', additions: 5, deletions: 1 },
            ],
          },
          startedAtUnixMs: 110,
          updatedAtUnixMs: 150,
        },
      ],
    });

    const { container } = render(createElement(SingleThreadPane, { thread, ...defaultProps }));

    const hud = screen.getByTestId('thread-hud');
    const card = screen.getByRole('region', { name: '2 changed files' });
    expect(hud.contains(card)).toBe(true);
    expect(container.querySelector('.kite-composer-shell')?.contains(card)).toBe(false);
    expect(within(card).getByText('+9')).toBeInTheDocument();
    expect(within(card).getByText('-2')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Open diff' }));
    expect(listener).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      workspaceName: 'Test Workspace',
      focusPaths: ['src/one.ts', 'src/two.ts'],
    });

    consumePendingDiffPreview();
    window.removeEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, onEvent);
  });

  it('keeps unassigned threads free of Code workspace fallback and forwards threadId when adding a folder', () => {
    const events: Array<{ threadId?: string }> = [];
    const onAddWs = (e: Event) => events.push((e as CustomEvent<{ threadId?: string }>).detail ?? {});
    window.addEventListener('kite:add-workspace', onAddWs);
    try {
      const onUpdateConfig = vi.fn();
      const thread = createThread({ id: 'thread-unassigned', workspaceId: null, items: [] });
      render(
        createElement(SingleThreadPane, {
          ...defaultProps,
          thread,
          workspaceId: 'ws-kite',
          workspaceName: 'kite',
          workspaces: [
            { id: 'ws-kite', name: 'kite' },
            { id: 'ws-local-name', name: 'Local' },
          ],
          onUpdateConfig,
        })
      );

      const header = screen.getByRole('toolbar', { name: 'Thread header' });
      expect(within(header).getByText('No folder')).toBeInTheDocument();
      expect(within(header).queryByText('kite')).not.toBeInTheDocument();

      const addFolderBtn = screen.getByRole('button', { name: 'Add a folder' });
      fireEvent.click(addFolderBtn);
      expect(events).toEqual([{ threadId: 'thread-unassigned' }]);

      // Selecting a folder from header updates thread workspaceId
      fireEvent.click(within(header).getByRole('button', { name: /No folder/i }));
      fireEvent.click(within(header).getByRole('button', { name: 'kite' }));
      expect(onUpdateConfig).toHaveBeenCalledWith({ workspaceId: 'ws-kite' });

      // Composer context strip must not confuse workspace named "Local" with null workspaceId
      fireEvent.click(screen.getByTitle('Select workspace environment'));
      const envDialog = screen.getByRole('dialog', { name: 'Workspace Environment' });
      const localNamedWsBtn = within(envDialog).getByRole('button', { name: 'Local' });
      expect(localNamedWsBtn.className).not.toContain('kite-context-menu-item--selected');
      fireEvent.click(within(envDialog).getByRole('button', { name: 'kite' }));
      expect(onUpdateConfig).toHaveBeenCalledWith({ workspaceId: 'ws-kite' });
    } finally {
      window.removeEventListener('kite:add-workspace', onAddWs);
    }
  });

  it('keeps real-time exploration, commands, edits, and mid-burst task updates inside one unified ChatWorkGroup and splits only on visible text', () => {
    const base = {
      title: null,
      detail: null,
      status: 'completed' as const,
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 10,
      attachments: [],
    };
    const thread = createThread({
      status: 'running',
      items: [
        { ...base, id: 'u1', kind: 'user', status: null, text: 'Inspect files and run tests' },
        { ...base, id: 't1', kind: 'tool', toolKind: 'read', title: 'Read a.ts', filePath: 'src/a.ts', text: '' },
        { ...base, id: 'n1', kind: 'notice' as ChatItem['kind'], text: 'unrecognized frame ping' },
        {
          ...base,
          id: 'note1',
          kind: 'note',
          text: 'The provider has not sent an update. Stop the turn if this stays quiet.',
        },
        { ...base, id: 'a-empty', kind: 'assistant', text: ' \n ' },
        {
          ...base,
          id: 'tl1',
          kind: 'tool',
          toolKind: 'taskList',
          toolName: 'update_steps',
          text: '',
          taskList: {
            tasks: [
              { content: 'Inspect files', status: 'in_progress' },
              { content: 'Run cargo test', status: 'pending' },
            ],
          },
        },
        { ...base, id: 't2', kind: 'tool', toolKind: 'read', title: 'Read b.ts', filePath: 'src/b.ts', text: '' },
        {
          ...base,
          id: 'tl2',
          kind: 'tool',
          toolKind: 'taskList',
          toolName: 'update_steps',
          text: '',
          taskList: {
            tasks: [
              { content: 'Inspect files', status: 'completed' },
              { content: 'Run cargo test', status: 'in_progress' },
            ],
          },
        },
        { ...base, id: 'c1', kind: 'command', command: 'cargo test', title: 'cargo test', text: '', status: 'running', streaming: true },
      ],
    });

    const { container, rerender } = render(
      createElement(SingleThreadPane, { thread, ...defaultProps, running: true }),
    );

    const groups = container.querySelectorAll('.chat-work-group');
    expect(groups).toHaveLength(1);
    const toggle = groups[0]!.querySelector('.chat-work-group__toggle') as HTMLButtonElement;
    expect(toggle).toHaveTextContent('Running cargo');
    expect(container.querySelector('.chat-work-entry[data-standalone="true"]')).toBeNull();
    expect(container.querySelectorAll('[data-testid="chat-task-timeline-row"]')).toHaveLength(1);

    fireEvent.click(toggle);
    const groupItems = groups[0]!.querySelector('.chat-work-group__items') as HTMLElement;
    expect(within(groupItems).getByTitle('Read src/a.ts')).toBeInTheDocument();
    expect(within(groupItems).getByTitle('Read src/b.ts')).toBeInTheDocument();
    expect(within(groupItems).getByTitle('Running cargo')).toBeInTheDocument();

    const splitThread = createThread({
      status: 'idle',
      items: [
        { ...base, id: 'u1', kind: 'user', status: null, text: 'Inspect and fix' },
        { ...base, id: 't1', kind: 'tool', toolKind: 'read', title: 'Read a.ts', filePath: 'src/a.ts', text: '' },
        { ...base, id: 'a-mid', kind: 'assistant', text: 'Found the bug, checking another file next.' },
        { ...base, id: 't2', kind: 'tool', toolKind: 'read', title: 'Read b.ts', filePath: 'src/b.ts', text: '' },
        { ...base, id: 't3', kind: 'tool', toolKind: 'edit', title: 'Edit a.ts', filePath: 'src/a.ts', text: '' },
      ],
    });

    rerender(createElement(SingleThreadPane, { thread: splitThread, ...defaultProps, running: false }));
    const splitGroups = container.querySelectorAll('.chat-work-group');
    expect(splitGroups).toHaveLength(2);
    expect(splitGroups[1]!.querySelector('.chat-work-group__toggle')).toHaveTextContent(
      'Read 1 file, Changed 1 file',
    );
    expect(container.querySelector('.chat-work-entry[data-standalone="true"]')).toBeNull();
    expect(screen.getByText('Found the bug, checking another file next.')).toBeInTheDocument();
  });

  it('queues messages while running, preserves them across thread switches, and supports expand, edit with draft restoration, and send now', () => {
    const onQueuePrompt = vi.fn();
    const onUpdateQueuedRuns = vi.fn();
    const onSendNowQueuedRun = vi.fn();
    const onSetAttachments = vi.fn();
    const onChangePrompt = vi.fn();

    const imgAtt = {
      resourceId: 'att-q1',
      displayName: 'mockup.png',
      isDirectory: false,
      byteSize: 1024,
      mimeType: 'image/png',
      previewDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    };

    const threadA = createThread({
      id: 'thread-a',
      title: 'Thread A',
      status: 'running',
      queuedRuns: [
        { id: 'q-1', text: 'First queued message', attachments: [imgAtt] },
        { id: 'q-2', text: 'Second queued message' },
        { id: 'q-3', text: 'Third queued message' },
        { id: 'q-4', text: 'Fourth queued message' },
      ],
    });
    const threadB = createThread({
      id: 'thread-b',
      title: 'Thread B',
      status: 'idle',
      queuedRuns: [],
    });

    const { rerender, container } = render(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread: threadA,
        running: true,
        prompt: 'Unsent current draft',
        attachments: [],
        onChangePrompt,
        onQueuePrompt,
        onUpdateQueuedRuns,
        onSendNowQueuedRun,
        onSetAttachments,
      })
    );

    const queueRegion = screen.getByRole('region', { name: 'Queued messages' });
    expect(container.querySelector('.kite-composer-shell')?.contains(queueRegion)).toBe(true);
    expect(queueRegion).toHaveAttribute('data-slot', 'queued-runs-card');
    expect(within(queueRegion).getByText('Queued Messages')).toBeInTheDocument();
    expect(queueRegion.querySelector('.queued-runs__count')?.textContent?.trim()).toBe('4');
    expect(within(queueRegion).getByText('First queued message')).toBeInTheDocument();
    expect(within(queueRegion).getByText('mockup.png')).toBeInTheDocument();
    expect(within(queueRegion).queryByText('Fourth queued message')).not.toBeInTheDocument();

    // Expand beyond 3 items and collapse
    fireEvent.click(within(queueRegion).getByRole('button', { name: 'Show 1 more' }));
    expect(within(queueRegion).getByText('Fourth queued message')).toBeInTheDocument();
    fireEvent.click(within(queueRegion).getByRole('button', { name: 'Show less' }));
    expect(within(queueRegion).queryByText('Fourth queued message')).not.toBeInTheDocument();

    // In-place edit loads queued message + attachments and cancelling restores the unsent draft
    const editButtons = within(queueRegion).getAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[0]);
    expect(onChangePrompt).toHaveBeenCalledWith('First queued message');
    expect(onSetAttachments).toHaveBeenCalledWith([imgAtt]);
    expect(within(queueRegion).getByText('Editing')).toBeInTheDocument();

    fireEvent.click(within(queueRegion).getByRole('button', { name: 'Cancel' }));
    expect(onChangePrompt).toHaveBeenLastCalledWith('Unsent current draft');
    expect(onSetAttachments).toHaveBeenLastCalledWith([]);

    // Send now triggers immediate dispatch callback
    const sendNowButtons = within(queueRegion).getAllByRole('button', { name: 'Send now' });
    fireEvent.click(sendNowButtons[0]);
    expect(onSendNowQueuedRun).toHaveBeenCalledWith('q-1');

    // Switch to Thread B and back to Thread A -> queued messages remain intact
    rerender(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread: threadB,
        running: false,
        prompt: '',
      })
    );
    expect(screen.queryByRole('region', { name: 'Queued messages' })).not.toBeInTheDocument();

    rerender(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread: threadA,
        running: true,
        prompt: '',
      })
    );
    expect(screen.getByRole('region', { name: 'Queued messages' })).toBeInTheDocument();
    expect(screen.getByText('First queued message')).toBeInTheDocument();
  });

  it('toasts generic process failures instead of docking a banner, and docks human-friendly network drop banners', () => {
    vi.mocked(toast.error).mockClear();
    const genericThread = createThread({
      turnFailure: { kind: 'processError', message: 'Provider exited unexpectedly with code 1' },
    });
    const { rerender } = render(createElement(SingleThreadPane, { thread: genericThread, ...defaultProps }));
    expect(toast.error).toHaveBeenCalledWith('Thread error', 'Provider exited unexpectedly with code 1');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    vi.mocked(toast.error).mockClear();
    const networkThread = createThread({
      id: 'thread-net-1',
      turnFailure: { kind: 'processError', message: 'API error: dial tcp failed' },
    });
    rerender(createElement(SingleThreadPane, { thread: networkThread, ...defaultProps }));
    expect(screen.getByRole('alert')).toHaveTextContent('Connection interrupted');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('docks usage-limit failures above the composer without a toast', () => {
    vi.mocked(toast.error).mockClear();
    const thread = createThread({
      turnFailure: { kind: 'usageLimit', message: 'Quota reached', resetAtUnixMs: null },
    });
    render(createElement(SingleThreadPane, { thread, ...defaultProps }));
    expect(screen.getByRole('alert')).toHaveTextContent('Usage limit reached');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('hides the composer folder and branch context strip once the thread starts while keeping the thread header', async () => {
    const draftThread = createThread({ id: 'thread-strip', items: [] });
    const { rerender } = render(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread: draftThread,
        running: false,
      }),
    );

    expect(screen.getByTitle('Select workspace environment')).toBeInTheDocument();
    expect(screen.getByRole('toolbar', { name: 'Thread header' })).toBeInTheDocument();

    const startedThread = createThread({
      id: 'thread-strip',
      items: [
        {
          id: 'u-1',
          kind: 'user',
          text: 'Ship the fix',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 100,
          attachments: [],
        },
      ],
    });

    rerender(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread: startedThread,
        running: true,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTitle('Select workspace environment')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('toolbar', { name: 'Thread header' })).toBeInTheDocument();
  });

  it('resets failure dismissal across thread switches and avoids re-toasting identical historical failures', () => {
    vi.mocked(toast.error).mockClear();

    const usageThreadA = createThread({
      id: 'thread-dismiss-a',
      turnFailure: { kind: 'usageLimit', message: 'Quota A', resetAtUnixMs: null },
    });
    const usageThreadB = createThread({
      id: 'thread-dismiss-b',
      turnFailure: { kind: 'usageLimit', message: 'Quota B', resetAtUnixMs: null },
    });
    const { rerender, unmount } = render(
      createElement(SingleThreadPane, { thread: usageThreadA, ...defaultProps })
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Quota A');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(createElement(SingleThreadPane, { thread: usageThreadB, ...defaultProps }));
    expect(screen.getByRole('alert')).toHaveTextContent('Quota B');
    unmount();

    const processThread = createThread({
      id: 'thread-revisit-toast',
      updatedAtUnixMs: 2000,
      turnFailure: { kind: 'processError', message: 'API error: lookup daily-cloudcode-pa failed' },
    });
    const firstMount = render(
      createElement(SingleThreadPane, { thread: processThread, ...defaultProps })
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    firstMount.unmount();

    const secondMount = render(
      createElement(SingleThreadPane, { thread: processThread, ...defaultProps })
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    secondMount.unmount();

    const newerFailure = createThread({
      id: 'thread-revisit-toast',
      updatedAtUnixMs: 3000,
      turnFailure: { kind: 'processError', message: 'API error: lookup daily-cloudcode-pa failed' },
    });
    render(createElement(SingleThreadPane, { thread: newerFailure, ...defaultProps }));
    expect(toast.error).toHaveBeenCalledTimes(2);
  });

  it('delegates queueing to onQueuePrompt without duplicating local rows and restores unsent draft after edit+save', () => {
    const onQueuePrompt = vi.fn();
    const onUpdateQueuedRuns = vi.fn();
    const initialThread = createThread({
      id: 'thread-q-edit',
      status: 'running',
      queuedRuns: [{ id: 'q-canonical-1', text: 'Original queued' }],
    });

    function QueueHarness() {
      const [prompt, setPrompt] = useState('Unsent current draft');
      const [attachments, setAttachments] = useState<any[]>([]);
      return createElement(SingleThreadPane, {
        ...defaultProps,
        thread: initialThread,
        running: true,
        prompt,
        attachments,
        onChangePrompt: setPrompt,
        onSetAttachments: setAttachments,
        onQueuePrompt,
        onUpdateQueuedRuns,
      });
    }

    render(createElement(QueueHarness));

    const queueRegion = screen.getByRole('region', { name: 'Queued messages' });
    fireEvent.click(within(queueRegion).getByRole('button', { name: 'Edit' }));
    const textbox = screen.getByRole('textbox');
    expect(textbox).toHaveValue('Original queued');
    fireEvent.change(textbox, { target: { value: 'Edited queued' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onUpdateQueuedRuns).toHaveBeenCalledWith(
      [{ id: 'q-canonical-1', text: 'Edited queued' }],
      undefined,
    );
    expect(screen.getByRole('textbox')).toHaveValue('Unsent current draft');

    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    expect(onQueuePrompt).toHaveBeenCalledWith('Unsent current draft', []);
    expect(queueRegion.querySelector('.queued-runs__count')?.textContent?.trim()).toBe('1');
  });

  it('allows launching Voice Mode in a fresh thread while running and keeps ChatPlanPanel disabled while running', async () => {
    const { voiceSessionStore } = await import('../../../lib/operator/voice/voiceSessionStore');
    voiceSessionStore.stopSession();
    const onNewThread = vi.fn().mockResolvedValue('voice-thread-new');
    const thread = createThread({
      id: 'thread-busy',
      status: 'running',
      activePlan: {
        id: 'plan-1',
        revision: 1,
        markdown: '# Proposed Plan\n- Step 1',
        status: 'ready',
      },
    });

    render(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread,
        running: true,
        onNewThread,
      }),
    );

    const voiceBtn = screen.getByLabelText('Start voice session');
    expect(voiceBtn).not.toBeDisabled();
    fireEvent.click(voiceBtn);

    await waitFor(() => {
      expect(onNewThread).toHaveBeenCalledTimes(1);
      expect(voiceSessionStore.getSnapshot().boundThreadId).toBe('voice-thread-new');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Proposed Plan' }));
    expect(screen.getByRole('button', { name: 'Implement' })).toBeDisabled();

    voiceSessionStore.stopSession();
  });

  it('renders the Kite Voice Stage with interactive living figure, Spanish eyebrow, and quick-action chips when Voice Mode is active on a blank thread', async () => {
    resetAppLocaleForTests('es');
    const { voiceSessionStore } = await import('../../../lib/operator/voice/voiceSessionStore');
    voiceSessionStore.stopSession();
    const blankThread = createThread({
      id: 'thread-voice-blank',
      items: [],
    });

    const textExecutor = vi.fn().mockResolvedValue(undefined);
    voiceSessionStore.registerTextTurnExecutor(textExecutor);
    voiceSessionStore.startSession('thread-voice-blank', 'thread');

    try {
      render(
        createElement(SingleThreadPane, {
          ...defaultProps,
          thread: blankThread,
          workspaceName: undefined,
        }),
      );

      const hero = screen.getByTestId('thread-voice-hero');
      expect(hero).toHaveAttribute('data-state', 'listening');
      expect(within(hero).queryByTestId('zed-orb')).toBeNull();
      expect(document.querySelector('.chat-voice-stage__frame')).toBeNull();
      expect(screen.queryByTestId('voice-stage-atmosphere')).toBeNull();
      expect(screen.getByTestId('thread-voice-eyebrow')).toHaveTextContent('SESIÓN DE VOZ · EN VIVO');
      expect(screen.getByRole('heading', { name: /Listo para coordinar/i })).toBeInTheDocument();
      expect(screen.queryByText(/Zed/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add a folder' })).not.toBeInTheDocument();

      // Quick-action chips render semantic leading icon + trailing arrow cue and trigger voice turn cleanly (S3)
      const quickPrompts = screen.getByTestId('thread-voice-quick-prompts');
      const quickButtons = within(quickPrompts).getAllByRole('button');
      expect(quickButtons).toHaveLength(3);
      for (const btn of quickButtons) {
        expect(btn.querySelector('.chat-voice-prompt-chip__icon svg')).not.toBeNull();
        expect(btn.querySelector('.chat-voice-prompt-chip__arrow')).not.toBeNull();
      }
      const chip = screen.getByRole('button', { name: '¿Qué agentes están activos?' });
      fireEvent.click(chip);
      await waitFor(() => {
        expect(textExecutor).toHaveBeenCalledWith(
          '¿Qué agentes están activos?',
          'thread-voice-blank',
          'ws-1'
        );
      });

      // Wait for transient liveVoiceTurn to settle and draft Voice Stage to reappear, then mute mic via footer control
      await screen.findByTestId('thread-voice-hero');
      fireEvent.click(screen.getByLabelText('Silenciar micrófono'));
      expect(screen.getByTestId('thread-voice-hero')).toHaveAttribute('data-state', 'muted');
      expect(screen.getByTestId('thread-voice-eyebrow')).toHaveTextContent('MICRÓFONO EN PAUSA');
      expect(screen.getByRole('heading', { name: 'Micrófono en pausa' })).toBeInTheDocument();

      // Live locale switch updates the active Voice Stage immediately
      act(() => {
        setAppLocale('en');
      });
      expect(screen.getByTestId('thread-voice-eyebrow')).toHaveTextContent('MIC PAUSED');
      expect(screen.getByRole('heading', { name: 'Mic paused' })).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
      voiceSessionStore.setMicMuted(false);
      voiceSessionStore.registerTextTurnExecutor(null);
      voiceSessionStore.stopSession();
    }
  });

  it('shows Resume when an interrupted idle thread has stoppedByBuilder and omits follow-up queue prompt on subagent threads with directNotice', () => {
    const stoppedThread = createThread({
      status: 'idle',
      stoppedByBuilder: true,
      queuedRuns: [],
    });
    const { rerender } = render(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread: stoppedThread,
        running: false,
      })
    );
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();

    const subagentThread = createThread({
      status: 'running',
      parentThreadId: 'parent-1',
      startedByAgent: true,
    });
    rerender(
      createElement(SingleThreadPane, {
        ...defaultProps,
        thread: subagentThread,
        running: true,
        onSteerPrompt: vi.fn(),
        onQueuePrompt: vi.fn(),
      })
    );
    expect(screen.getByText('Message the parent thread.')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Write a follow-up while your agent works…')).toBeNull();
  });

  it('auto-scrolls to the newest message during updates and re-pins when sending a new user turn', () => {
    const baseItem = (id: string, kind: 'user' | 'assistant', text: string): ChatItem => ({
      id,
      kind,
      text,
      title: null,
      detail: null,
      status: 'completed',
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 1000,
      attachments: [],
    });

    const initialThread = createThread({
      id: 'thread-autoscroll-1',
      status: 'running',
      items: [baseItem('u1', 'user', 'Start task')],
    });
    const { container, rerender } = render(
      createElement(SingleThreadPane, {
        thread: initialThread,
        ...defaultProps,
        running: true,
      }),
    );

    const scroller = container.querySelector('.chat-transcript') as HTMLDivElement;
    expect(scroller).not.toBeNull();
    let scrollHeight = 600;
    const clientHeight = 300;
    let scrollTop = 300;
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Streaming assistant response grows while pinned -> scrolls to new bottom
    scrollHeight = 960;
    rerender(
      createElement(SingleThreadPane, {
        thread: createThread({
          id: 'thread-autoscroll-1',
          status: 'running',
          items: [
            baseItem('u1', 'user', 'Start task'),
            baseItem('a1', 'assistant', 'Streaming update 1'),
          ],
        }),
        ...defaultProps,
        running: true,
      }),
    );
    expect(scrollTop).toBe(660);

    // User scrolls up manually -> stays put while streaming continues
    scrollTop = 120;
    fireEvent.scroll(scroller);
    scrollHeight = 1200;
    rerender(
      createElement(SingleThreadPane, {
        thread: createThread({
          id: 'thread-autoscroll-1',
          status: 'running',
          items: [
            baseItem('u1', 'user', 'Start task'),
            baseItem('a1', 'assistant', 'Streaming update 1\n\nMore lines arriving'),
          ],
        }),
        ...defaultProps,
        running: true,
      }),
    );
    expect(scrollTop).toBe(120);

    // User sends another message -> snaps back to the live edge
    scrollHeight = 1400;
    rerender(
      createElement(SingleThreadPane, {
        thread: createThread({
          id: 'thread-autoscroll-1',
          status: 'running',
          items: [
            baseItem('u1', 'user', 'Start task'),
            baseItem('a1', 'assistant', 'Streaming update 1\n\nMore lines arriving'),
            baseItem('u2', 'user', 'Next turn'),
          ],
        }),
        ...defaultProps,
        running: true,
      }),
    );
    expect(scrollTop).toBe(1100);
  });

  it('keeps window listeners stable while typing and synchronously re-pins the transcript when the composer grows', () => {
    const addListenerSpy = vi.spyOn(window, 'addEventListener');
    const items: ChatItem[] = [
      {
        id: 'u1',
        kind: 'user',
        text: 'Start working',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1,
        attachments: [],
      },
      {
        id: 'a1',
        kind: 'assistant',
        text: 'Working through the codebase now.',
        title: null,
        detail: null,
        status: null,
        streaming: true,
        exitCode: null,
        createdAtUnixMs: 2,
        attachments: [],
      },
    ];
    const thread = createThread({ items, status: 'running' });

    function StatefulHarness() {
      const [prompt, setPrompt] = useState('');
      return createElement(SingleThreadPane, {
        ...defaultProps,
        thread,
        running: true,
        prompt,
        onChangePrompt: setPrompt,
      });
    }

    const { container } = render(createElement(StatefulHarness));
    const scroller = container.querySelector('.chat-transcript') as HTMLDivElement;
    const textarea = container.querySelector('.kite-composer-shell textarea') as HTMLTextAreaElement;
    expect(scroller).toBeTruthy();
    expect(textarea).toBeTruthy();

    let scrollerClientHeight = 300;
    const scrollerScrollHeight = 800;
    let scrollerScrollTop = 500;
    Object.defineProperty(scroller, 'clientHeight', {
      configurable: true,
      get: () => scrollerClientHeight,
    });
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      get: () => scrollerScrollHeight,
    });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollerScrollTop,
      set: (value: number) => {
        scrollerScrollTop = Math.min(value, Math.max(0, scrollerScrollHeight - scrollerClientHeight));
      },
    });

    let composerHeight = 62;
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      get: () => composerHeight,
    });

    const initialCiteListenerCount = addListenerSpy.mock.calls.filter(
      ([eventName]) => eventName === 'kite:cite',
    ).length;

    fireEvent.change(textarea, { target: { value: 'a' } });
    fireEvent.change(textarea, { target: { value: 'ab' } });

    const citeListenerCountAfterTyping = addListenerSpy.mock.calls.filter(
      ([eventName]) => eventName === 'kite:cite',
    ).length;
    expect(citeListenerCountAfterTyping).toBe(initialCiteListenerCount);

    // Simulate wrapping onto a second line shrinking the transcript viewport synchronously.
    composerHeight = 96;
    scrollerClientHeight = 266;
    fireEvent.change(textarea, { target: { value: 'line 1\nline 2' } });

    expect(textarea.style.height).toBe('96px');
    expect(scrollerScrollTop).toBe(534);

    addListenerSpy.mockRestore();
  });

  it('locks composer host minHeight while measuring textarea scrollHeight so multi-line typing never clamps transcript scrollTop', () => {
    const items: ChatItem[] = [
      {
        id: 'u-multi',
        kind: 'user',
        text: 'explain the bug',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1,
        attachments: [],
      },
      {
        id: 'a-multi',
        kind: 'assistant',
        text: 'Here is a long completed response.',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2,
        attachments: [],
      },
    ];
    const thread = createThread({ items, status: 'idle' });

    function StatefulHarness() {
      const [prompt, setPrompt] = useState('line 1\nline 2\nline 3\nline 4');
      return createElement(SingleThreadPane, {
        ...defaultProps,
        thread,
        running: false,
        prompt,
        onChangePrompt: setPrompt,
      });
    }

    const { container } = render(createElement(StatefulHarness));
    const scroller = container.querySelector('.chat-transcript') as HTMLDivElement;
    const composerMain = container.querySelector('[data-slot="composer-main"]') as HTMLDivElement;
    const textarea = container.querySelector('.kite-composer-shell textarea') as HTMLTextAreaElement;
    expect(scroller).toBeTruthy();
    expect(composerMain).toBeTruthy();
    expect(textarea).toBeTruthy();

    let scrollerClientHeight = 551;
    const scrollerScrollHeight = 1068;
    let scrollerScrollTop = 517;
    const scrollTopWrites: number[] = [];

    Object.defineProperty(scroller, 'clientHeight', {
      configurable: true,
      get: () => scrollerClientHeight,
    });
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      get: () => scrollerScrollHeight,
    });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollerScrollTop,
      set: (value: number) => {
        scrollTopWrites.push(value);
        scrollerScrollTop = Math.min(value, Math.max(0, scrollerScrollHeight - scrollerClientHeight));
      },
    });
    Object.defineProperty(composerMain, 'offsetHeight', {
      configurable: true,
      get: () => 136,
    });

    const observedHostMinHeights: string[] = [];
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      get: () => {
        observedHostMinHeights.push(composerMain.style.minHeight);
        // Model Blink's flex reflow: if the textarea collapses to 'auto' without the host locked,
        // the sibling transcript expands by 40px and Blink immediately clamps scrollTop upward.
        if (textarea.style.height === 'auto' && !composerMain.style.minHeight) {
          scrollerClientHeight = 591;
          scrollerScrollTop = Math.min(scrollerScrollTop, scrollerScrollHeight - scrollerClientHeight);
          scrollerClientHeight = 551;
        }
        return 99;
      },
    });

    fireEvent.change(textarea, { target: { value: 'line 1\nline 2\nline 3\nline 4a' } });

    expect(observedHostMinHeights).toContain('136px');
    expect(composerMain.style.minHeight).toBe('');
    expect(textarea.style.height).toBe('99px');
    expect(scrollerScrollTop).toBe(517);
    expect(scrollTopWrites).toHaveLength(0);
  });

  it('keeps composer mounted in thread-composer-region during draft-to-conversation transition', () => {
    const draftThread = createThread({ id: 'draft-motion-1', title: 'New Chat', items: [], status: 'idle' });
    const view = render(
      createElement(SingleThreadPane, {
        thread: draftThread,
        ...defaultProps,
      })
    );

    const composerRegion = view.container.querySelector('[data-testid="thread-composer-region"]');
    expect(composerRegion).not.toBeNull();
    expect(composerRegion).toHaveClass('chat-thread-layout__composer', 'chat-thread-layout__composer--thread');
    expect(composerRegion?.querySelector('.kite-composer-shell')).not.toBeNull();
    expect(view.container.querySelector('.chat-draft-hero')).not.toBeNull();

    const startedThread = createThread({
      id: 'draft-motion-1',
      title: 'New Chat',
      status: 'running',
      items: [
        {
          id: 'u-client-1',
          kind: 'user',
          text: '/swarm build auth',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1,
          attachments: [],
        },
      ],
    });
    view.rerender(
      createElement(SingleThreadPane, {
        thread: startedThread,
        ...defaultProps,
        running: true,
      })
    );

    expect(view.container.querySelector('[data-testid="thread-composer-region"]')).toBe(composerRegion);
    expect(view.container.querySelector('.chat-transcript')).not.toBeNull();
  });

  it('shows Jump to latest when scrolled away on an overflowing thread and pins to bottom on click', () => {
    const thread = createThread({
      id: 'thread-jump-latest-1',
      status: 'idle',
      items: [
        {
          id: 'u1',
          kind: 'user',
          text: 'Explain the bug',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1,
          attachments: [],
        },
        {
          id: 'a1',
          kind: 'assistant',
          text: 'Here is the complete explanation and fix.',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 2,
          attachments: [],
        },
      ],
    });

    const { container } = render(
      createElement(SingleThreadPane, {
        thread,
        ...defaultProps,
      }),
    );

    const scroller = container.querySelector('.chat-transcript') as HTMLDivElement;
    expect(scroller).not.toBeNull();
    let scrollHeight = 1400;
    const clientHeight = 400;
    let scrollTop = 1000;
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    expect(container.querySelector('[data-testid="thread-jump-latest"]')).toBeNull();

    // User scrolls up -> Jump to latest pill appears
    scrollTop = 120;
    fireEvent.scroll(scroller);
    const jumpBtn = container.querySelector('[data-testid="thread-jump-latest"]') as HTMLButtonElement | null;
    expect(jumpBtn).not.toBeNull();

    // Clicking Jump to latest pins to bottom and hides the pill
    fireEvent.click(jumpBtn!);
    expect(scrollTop).toBe(1000);
    expect(container.querySelector('[data-testid="thread-jump-latest"]')).toBeNull();
  });

  it('pauses live-edge auto-scroll when clicking a ThreadTurnRail turn dot', () => {
    const thread = createThread({
      id: 'thread-turn-rail-pause',
      status: 'running',
      items: [
        {
          id: 'u1',
          kind: 'user',
          text: 'First turn prompt',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1,
          attachments: [],
        },
        {
          id: 'a1',
          kind: 'assistant',
          text: 'First turn answer',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 2,
          attachments: [],
        },
        {
          id: 'u2',
          kind: 'user',
          text: 'Second turn prompt',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 3,
          attachments: [],
        },
        {
          id: 'a2',
          kind: 'assistant',
          text: 'Second turn streaming answer',
          title: null,
          detail: null,
          status: null,
          streaming: true,
          exitCode: null,
          createdAtUnixMs: 4,
          attachments: [],
        },
      ],
    });

    const { container, rerender } = render(
      createElement(SingleThreadPane, {
        thread,
        ...defaultProps,
        running: true,
      }),
    );

    const scroller = container.querySelector('.chat-transcript') as HTMLDivElement;
    let scrollHeight = 1400;
    const clientHeight = 400;
    let scrollTop = 1000;
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    const firstTurnNode = container.querySelector('[data-turn-user-id="u1"]') as HTMLElement | null;
    expect(firstTurnNode).not.toBeNull();
    firstTurnNode!.scrollIntoView = vi.fn(() => {
      scrollTop = 40;
    });

    const railDots = container.querySelectorAll('.chat-turn-rail__dot');
    expect(railDots.length).toBe(2);
    fireEvent.click(railDots[0]!);

    // Live edge should now be paused so streaming updates do not yank scrollTop back to bottom
    expect(container.querySelector('[data-testid="thread-jump-latest"]')).not.toBeNull();
    scrollHeight = 1800;
    rerender(
      createElement(SingleThreadPane, {
        thread: {
          ...thread,
          items: [
            ...thread.items.slice(0, 3),
            { ...thread.items[3]!, text: 'Second turn streaming answer with more tokens' },
          ],
        },
        ...defaultProps,
        running: true,
      }),
    );
    expect(scrollTop).toBe(40);
  });

  it('renders pendingApproval inline inside the transcript by default and switches live between inline and docked placement', () => {
    window.localStorage.removeItem('kite:approval-placement');
    const onApprovalDecision = vi.fn();
    const thread = createThread({
      items: [
        {
          id: 'u-apr-1',
          kind: 'user',
          text: 'Run cargo check for me',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1,
          attachments: [],
        },
      ],
      pendingApproval: {
        id: 'apr-dual-1',
        toolName: 'shell',
        title: 'Run cargo check',
        detail: 'cargo check --manifest-path src-tauri/Cargo.toml',
        risk: 'command',
        impact: 'Runs compiler check',
      },
    });

    const { container } = render(
      createElement(SingleThreadPane, {
        thread,
        ...defaultProps,
        onApprovalDecision,
      }),
    );

    const inlineSlot = screen.getByTestId('thread-inline-approval-slot');
    const card = screen.getByTestId('chat-approval-card');
    expect(inlineSlot.contains(card)).toBe(true);
    expect(card).toHaveAttribute('data-approval-variant', 'inline');
    expect(screen.queryByTestId('chat-approval-placement-toggle')).not.toBeInTheDocument();

    // Switch to docked placement live via approvalPlacement preference store
    act(() => {
      setApprovalPlacement('docked');
    });
    expect(window.localStorage.getItem('kite:approval-placement')).toBe('docked');
    expect(screen.queryByTestId('thread-inline-approval-slot')).not.toBeInTheDocument();

    const dockedCard = screen.getByTestId('chat-approval-card');
    expect(dockedCard).toHaveAttribute('data-approval-variant', 'docked');
    expect(container.querySelector('.kite-composer-shell')?.contains(dockedCard)).toBe(true);

    // Switch back inline
    act(() => {
      setApprovalPlacement('inline');
    });
    expect(window.localStorage.getItem('kite:approval-placement')).toBe('inline');
    expect(screen.getByTestId('thread-inline-approval-slot')).toBeInTheDocument();

    window.localStorage.removeItem('kite:approval-placement');
  });

  it('switches draft heading and action controls live between en and es', () => {
    resetAppLocaleForTests('en');
    try {
      render(
        createElement(SingleThreadPane, {
          ...defaultProps,
          thread: createThread({ items: [], workspaceId: undefined }),
          workspaceId: null,
          workspaceName: undefined,
          workspaces: [],
        }),
      );
      expect(screen.getByRole('heading', { name: "What's on your mind?" })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add a folder' })).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });
      expect(screen.getByRole('heading', { name: '¿En qué estás pensando?' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agregar una carpeta' })).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });

  it('keeps incoming transcript and user bubble at opacity 1 on frame 0 of draft-to-conversation transition', async () => {
    const { MotionProvider } = await import('../../../motion/standard/context');
    const prevMotion = document.documentElement.dataset.motion;
    document.documentElement.dataset.motion = 'full';
    try {
      const draftThread = createThread({ id: 'draft-instant-1', title: 'New Chat', items: [], status: 'idle' });
      const view = render(
        createElement(
          MotionProvider,
          null,
          createElement(SingleThreadPane, {
            ...defaultProps,
            thread: draftThread,
            prompt: 'Keep me visible on enter',
          })
        )
      );

      const startedThread = createThread({
        id: 'draft-instant-1',
        title: 'New Chat',
        status: 'running',
        items: [
          {
            id: 'u-instant-1',
            kind: 'user',
            text: 'Keep me visible on enter',
            title: null,
            detail: null,
            status: 'completed',
            streaming: false,
            exitCode: null,
            createdAtUnixMs: 1,
            attachments: [],
          },
        ],
      });

      view.rerender(
        createElement(
          MotionProvider,
          null,
          createElement(SingleThreadPane, {
            ...defaultProps,
            thread: startedThread,
            prompt: '',
            running: true,
          })
        )
      );

      const transcript = view.container.querySelector('.chat-transcript') as HTMLElement | null;
      const transcriptMotionWrapper = transcript?.parentElement as HTMLElement | null;
      const userBubble = view.container.querySelector('[data-turn-user-id="u-instant-1"]') as HTMLElement | null;
      const exitingHero = view.container.querySelector('.chat-draft-hero') as HTMLElement | null;

      expect(transcript).not.toBeNull();
      expect(userBubble).not.toBeNull();
      expect(transcriptMotionWrapper?.style.opacity).not.toBe('0');
      expect(userBubble?.style.opacity).not.toBe('0');
      if (exitingHero) {
        expect(exitingHero.style.pointerEvents).toBe('none');
      }
    } finally {
      if (prevMotion === undefined) delete document.documentElement.dataset.motion;
      else document.documentElement.dataset.motion = prevMotion;
    }
  });

  it('displays unregistered workingDirectory folder name instead of Local and offers explicit Add as project confirmation', async () => {
    resetAppLocaleForTests('en');
    const ipc = await import('../../../lib/ipc');
    const addMock = vi.mocked(ipc.addWorkspaceByPath);
    addMock.mockResolvedValueOnce({
      id: 'ws-kite-mobile-new',
      displayName: 'kite-mobile',
      createdAtUnixMs: 1,
      lastOpenedAtUnixMs: 1,
      pinned: false,
      available: true,
    });
    const onUpdateConfig = vi.fn();
    let workspacesChangedFired = false;
    const onWsChanged = () => {
      workspacesChangedFired = true;
    };
    window.addEventListener('kite:workspaces-changed', onWsChanged);

    try {
      render(
        createElement(SingleThreadPane, {
          ...defaultProps,
          thread: createThread({
            id: 'th-mobile-unreg',
            title: 'Fix Mobile Bugs',
            workspaceId: null,
            workingDirectory: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile',
            items: [
              {
                id: 'u-1',
                kind: 'user',
                text: 'Fix mobile bugs',
                title: null,
                detail: null,
                status: 'completed',
                streaming: false,
                exitCode: null,
                createdAtUnixMs: 1,
                attachments: [],
              },
            ],
          }),
          workspaceId: null,
          workspaceName: undefined,
          workspaces: [{ id: 'ws-kite', displayName: 'kite' }],
          onUpdateConfig,
        }),
      );

      // Header button shows "kite-mobile" instead of "No folder"
      const headerWsBtn = screen.getByTitle(/C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile/);
      expect(headerWsBtn).toHaveTextContent('kite-mobile');
      expect(headerWsBtn).not.toHaveTextContent('No folder');

      // Clicking header workspace button exposes explicit Add "kite-mobile" as project action
      fireEvent.click(headerWsBtn);
      const addProjectBtn = screen.getByRole('button', { name: 'Add "kite-mobile" as project' });
      expect(addProjectBtn).toBeInTheDocument();

      fireEvent.click(addProjectBtn);
      await waitFor(() => {
        expect(addMock).toHaveBeenCalledWith('C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile');
      });
      await waitFor(() => {
        expect(onUpdateConfig).toHaveBeenCalledWith({ workspaceId: 'ws-kite-mobile-new' });
      });
      expect(workspacesChangedFired).toBe(true);
    } finally {
      window.removeEventListener('kite:workspaces-changed', onWsChanged);
      addMock.mockReset();
      addMock.mockResolvedValue(null);
      resetAppLocaleForTests();
    }
  });

  it('renders cleanly inside ErrorBoundary when a cold summary thread carries a backend changedFilesSummary object', async () => {
    const { ErrorBoundary } = await import('../../ui/ErrorBoundary');
    const summaryThread = createThread({
      id: 'thread-summary-obj',
      items: [],
      isHydratingTail: true,
      changedFilesSummary: {
        filesCount: 2,
        addedLines: 14,
        removedLines: 3,
        paths: ['src/boot.ts', 'src/other.ts'],
        files: [
          { path: 'src/boot.ts', additions: 10, deletions: 1 },
          { path: 'src/other.ts', additions: 4, deletions: 2 },
        ],
      },
    });
    // Simulate a backend summary payload without `mode` set yet.
    delete (summaryThread as Partial<ExtendedChatThread>).mode;

    render(
      <ErrorBoundary name="ChatView">
        <SingleThreadPane
          {...defaultProps}
          thread={summaryThread}
        />
      </ErrorBoundary>
    );

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('thread-tail-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('thread-composer-region')).toBeInTheDocument();
  });

  it('keeps thread-tail-skeleton visible while isHydratingTail is true even when an optimistic prompt row is present', () => {
    const hydratingWithPrompt = createThread({
      id: 'thread-hydrating-with-prompt',
      isHydratingTail: true,
      items: [
        {
          id: 'opt-1',
          kind: 'user',
          text: 'continua',
          title: null,
          detail: null,
          status: 'completed',
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1000,
          attachments: [],
        },
      ],
    });

    render(<SingleThreadPane {...defaultProps} thread={hydratingWithPrompt} />);

    expect(screen.getByTestId('thread-tail-skeleton')).toBeInTheDocument();
    expect(screen.getByText('continua')).toBeInTheDocument();
  });

  it('reveals the entire conversation in a single click on Show earlier messages (>248 local rows and backend tail)', async () => {
    const buildItems = (start: number, count: number): ChatItem[] =>
      Array.from({ length: count }, (_, idx) => {
        const n = start + idx;
        return {
          id: `bulk-msg-${n}`,
          kind: (n % 2 === 1 ? 'user' : 'assistant') as 'user' | 'assistant',
          text: `Conversation message #${n}`,
          title: null,
          detail: null,
          status: 'completed',
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1000 + n,
          attachments: [],
        };
      });

    // Case 1: 320 local rows (> 48 initial + 200 old step) must ALL appear on a single click
    const fullLocalThread = createThread({
      id: 'thread-full-one-click-local',
      items: buildItems(1, 320),
      hasEarlierItems: false,
      loadedFromIndex: 0,
      totalItemsCount: 320,
    });
    const { unmount } = render(
      <SingleThreadPane {...defaultProps} thread={fullLocalThread} />
    );

    expect(screen.queryByText('Conversation message #1')).not.toBeInTheDocument();
    expect(screen.getByText('Conversation message #320')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Show earlier messages/i }));

    expect(screen.getByText('Conversation message #1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show earlier messages/i })).not.toBeInTheDocument();
    unmount();

    // Case 2: Tail-sliced thread (60 items loaded of 320 total, 48 initially visible) must trigger
    // full hydration AND unlock all rows in a single click with no second click needed.
    const onLoadEarlierItems = vi.fn();
    const onEnsureFullHydrated = vi.fn().mockResolvedValue(undefined);
    const tailThread = createThread({
      id: 'thread-full-one-click-tail',
      items: buildItems(261, 60),
      hasEarlierItems: true,
      loadedFromIndex: 260,
      totalItemsCount: 320,
    });
    const { rerender } = render(
      <SingleThreadPane
        {...defaultProps}
        thread={tailThread}
        onLoadEarlierItems={onLoadEarlierItems}
        onEnsureFullHydrated={onEnsureFullHydrated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Show earlier messages/i }));

    expect(onEnsureFullHydrated).toHaveBeenCalledTimes(1);
    expect(onLoadEarlierItems).not.toHaveBeenCalled();

    // Once backend full hydration resolves with all 320 items, message #1 must already be rendered
    // with zero extra clicks.
    rerender(
      <SingleThreadPane
        {...defaultProps}
        thread={createThread({
          id: 'thread-full-one-click-tail',
          items: buildItems(1, 320),
          hasEarlierItems: false,
          loadedFromIndex: 0,
          totalItemsCount: 320,
        })}
        onLoadEarlierItems={onLoadEarlierItems}
        onEnsureFullHydrated={onEnsureFullHydrated}
      />
    );

    expect(screen.getByText('Conversation message #1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show earlier messages/i })).not.toBeInTheDocument();
  });

  it('shows all user turn dots in ThreadTurnRail on a collapsed tail-sliced thread and expands + scrolls to a clicked earlier dot', () => {
    const makePair = (n: number): ChatItem[] => [
      {
        id: `rail-u-${n}`,
        kind: 'user',
        text: `User prompt #${n}`,
        title: null,
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1_762_900_000_000 + n * 1000,
        attachments: [],
      },
      {
        id: `rail-a-${n}`,
        kind: 'assistant',
        text: `Assistant reply #${n}`,
        title: null,
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1_762_900_000_500 + n * 1000,
        attachments: [],
      },
    ];

    const onEnsureFullHydrated = vi.fn().mockResolvedValue(undefined);
    const tailThread = createThread({
      id: 'thread-turn-rail-collapsed-tail',
      items: [...makePair(4), ...makePair(5)],
      hasEarlierItems: true,
      loadedFromIndex: 6,
      totalItemsCount: 10,
      earlierTurnIndex: [
        { userItemId: 'rail-u-1', promptText: 'User prompt #1', assistantPreview: 'Assistant reply #1', createdAtUnixMs: 1_762_900_001_000 },
        { userItemId: 'rail-u-2', promptText: 'User prompt #2', assistantPreview: 'Assistant reply #2', createdAtUnixMs: 1_762_900_002_000 },
        { userItemId: 'rail-u-3', promptText: 'User prompt #3', assistantPreview: 'Assistant reply #3', createdAtUnixMs: 1_762_900_003_000 },
      ],
    });

    const { container, rerender } = render(
      <SingleThreadPane
        {...defaultProps}
        thread={tailThread}
        onEnsureFullHydrated={onEnsureFullHydrated}
      />,
    );

    const railDots = container.querySelectorAll('.chat-turn-rail__dot');
    expect(railDots).toHaveLength(5);

    fireEvent.mouseEnter(railDots[0]!);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent('User prompt #1');
    expect(tooltip).toHaveTextContent('Assistant reply #1');
    expect(tooltip).toHaveTextContent('1 of 5');

    // Click first collapsed dot -> triggers full hydration once (guarded on rapid second click)
    fireEvent.click(railDots[0]!);
    expect(onEnsureFullHydrated).toHaveBeenCalledTimes(1);

    const scrollSpy = vi.fn();
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      rerender(
        <SingleThreadPane
          {...defaultProps}
          thread={createThread({
            id: 'thread-turn-rail-collapsed-tail',
            items: [...makePair(1), ...makePair(2), ...makePair(3), ...makePair(4), ...makePair(5)],
            hasEarlierItems: false,
            loadedFromIndex: 0,
            totalItemsCount: 10,
          })}
          onEnsureFullHydrated={onEnsureFullHydrated}
        />,
      );

      expect(container.querySelector('[data-turn-user-id="rail-u-1"]')).not.toBeNull();
      expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
      expect(container.querySelectorAll('.chat-turn-rail__dot')).toHaveLength(5);
      expect(screen.queryByRole('button', { name: /Show earlier messages/i })).not.toBeInTheDocument();
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('pins to the bottom when switching to an older thread whose tail hydrates after an optimistic empty shell', () => {
    const baseItem = (id: string, kind: ChatItem['kind'], text: string): ChatItem => ({
      id,
      kind,
      text,
      title: null,
      detail: null,
      status: 'completed',
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 1,
      attachments: [],
    });

    const threadA = createThread({
      id: 'thread-switch-a',
      items: [baseItem('ua1', 'user', 'First'), baseItem('aa1', 'assistant', 'Answer A')],
    });
    const { container, rerender } = render(
      <SingleThreadPane {...defaultProps} thread={threadA} />
    );

    const scroller = container.querySelector('.chat-transcript') as HTMLDivElement;
    expect(scroller).not.toBeNull();
    let scrollHeight = 1200;
    const clientHeight = 400;
    let scrollTop = 800;
    Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Step 1: Switch to older Thread B optimistic empty shell (`isHydratingTail: true`)
    // Browser collapses scrollHeight -> clientHeight and clamps scrollTop -> 0.
    scrollHeight = 400;
    scrollTop = 0;
    rerender(
      <SingleThreadPane
        {...defaultProps}
        thread={createThread({
          id: 'thread-switch-b',
          items: [],
          isHydratingTail: true,
        })}
      />
    );

    // Step 2: Hydrated tail arrives with heavy tool/assistant items (zero user items in tail),
    // expanding scrollHeight while Chromium's queued clamp scroll event fires at scrollTop = 0.
    scrollHeight = 1400;
    fireEvent.scroll(scroller);
    rerender(
      <SingleThreadPane
        {...defaultProps}
        thread={createThread({
          id: 'thread-switch-b',
          items: [
            baseItem('tb1', 'tool', 'Ran 52 commands'),
            baseItem('ab1', 'assistant', 'Final assistant reply at the bottom'),
          ],
          isHydratingTail: false,
          hasEarlierItems: true,
          totalItemsCount: 664,
        })}
      />
    );

    expect(scrollTop).toBe(1000);
    expect(screen.queryByTestId('thread-jump-latest')).not.toBeInTheDocument();
  });

  it('renders CompactionDividerRow in live transcript, hides internalCompaction /compact user items, updates running->compacted, and keeps composer context ring visible when unknown', () => {
    const runningDivider: ChatItem = {
      id: 'cmp-live-1',
      kind: 'compaction',
      text: 'Compacting context…',
      title: null,
      detail: null,
      status: null,
      streaming: true,
      exitCode: null,
      createdAtUnixMs: 20,
      attachments: [],
      compaction: {
        state: 'running',
        tokensBefore: 215_000,
        mode: 'native',
        auto: true,
      },
    };
    const hiddenCompactUser: ChatItem = {
      id: 'u-cmp-1',
      kind: 'user',
      text: '/compact',
      title: null,
      detail: null,
      status: null,
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 19,
      attachments: [],
      internalCompaction: true,
    };
    const baseUser: ChatItem = {
      id: 'u-normal-1',
      kind: 'user',
      text: 'Investigate compaction',
      title: null,
      detail: null,
      status: null,
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 10,
      attachments: [],
    };
    const threadRunning = createThread({
      id: 'thread-compaction-e2e',
      provider: 'antigravity',
      model: 'gemini-4-neon',
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 10 },
        used: { kind: 'unknown', capturedAt: 20 },
      },
      items: [baseUser, hiddenCompactUser, runningDivider],
    });

    const { rerender } = render(<SingleThreadPane {...defaultProps} thread={threadRunning} />);

    // Synthetic /compact user bubble stays hidden; editorial compaction divider renders live.
    expect(screen.queryByText('/compact')).not.toBeInTheDocument();
    expect(screen.getByText('Compacting context…')).toBeInTheDocument();
    expect(screen.getByText('from 215k tokens')).toBeInTheDocument();

    // Context ring remains visible in composer even when contextUsage.used.kind === 'unknown'.
    const ringBtn = screen.getByTestId('composer-context-ring');
    expect(ringBtn).toBeInTheDocument();
    fireEvent.click(ringBtn);
    expect(screen.getByTestId('context-ring-provenance')).toHaveTextContent('Compacted');
    expect(screen.getByTestId('context-ring-autocompact-caption')).toHaveTextContent('Auto at 200k');
    expect(screen.getByTestId('context-ring-compact-btn')).toBeDisabled();

    // Transition same item ID from running -> compacted; ChatItemRow memo must re-render it.
    const completedDivider: ChatItem = {
      ...runningDivider,
      text: 'Auto-compacted',
      streaming: false,
      compaction: {
        state: 'compacted',
        tokensBefore: 215_000,
        tokensAfter: 38_400,
        mode: 'native',
        auto: true,
      },
    };
    rerender(
      <SingleThreadPane
        {...defaultProps}
        thread={{
          ...threadRunning,
          items: [baseUser, hiddenCompactUser, completedDivider],
        }}
      />
    );

    expect(screen.getByText('Auto-compacted')).toBeInTheDocument();
    expect(screen.getByText('215k → 38k tokens')).toBeInTheDocument();
    // Composer ring recovers post-compaction tokensAfter immediately instead of staying blank (`—`).
    expect(screen.getByTestId('context-ring-hero-pct')).toHaveTextContent('~3.7%');
    expect(screen.getByTestId('context-ring-summary')).toHaveTextContent('38.4k / 1M tokens');
    expect(screen.queryByRole('button', { name: /toggle checkpoint summary/i })).toBeNull();
  });

  it('suppresses duplicate Working status, protects QueuedRunsControl, and forces queue over steer while compaction is active', () => {
    const runningDivider: ChatItem = {
      id: 'cmp-active-protect-1',
      kind: 'compaction',
      text: 'Compacting context…',
      title: null,
      detail: null,
      status: null,
      streaming: true,
      exitCode: null,
      createdAtUnixMs: 25,
      attachments: [],
      compaction: {
        state: 'running',
        tokensBefore: 210_000,
        mode: 'native',
        auto: true,
      },
    };
    const baseUser: ChatItem = {
      id: 'u-protect-1',
      kind: 'user',
      text: 'Earlier turn',
      title: null,
      detail: null,
      status: null,
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 10,
      attachments: [],
    };
    const threadCompacting = createThread({
      id: 'thread-compacting-protect',
      status: 'running',
      items: [baseUser, runningDivider],
      queuedRuns: [{ id: 'q-wait-1', text: 'Next message after compaction', createdAtUnixMs: 30 }],
    });

    const onQueuePrompt = vi.fn();
    const onSteerPrompt = vi.fn();
    const onSendNowQueuedRun = vi.fn();

    window.localStorage.setItem('kite_default_follow_up', 'steer');
    try {
      const { container } = render(
        <SingleThreadPane
          {...defaultProps}
          thread={threadCompacting}
          running={true}
          prompt="Queue me safely"
          onQueuePrompt={onQueuePrompt}
          onSteerPrompt={onSteerPrompt}
          onSendNowQueuedRun={onSendNowQueuedRun}
        />
      );

      // Duplicate TurnActivityStatus ("Working…") is suppressed while CompactionDividerRow is running.
      expect(screen.getByText('Compacting context…')).toBeInTheDocument();
      expect(container.querySelector('.chat-turn-activity')).toBeNull();

      // QueuedRunsControl explains it is waiting for compaction and blocks destructive Send now.
      expect(screen.getByText('Waiting for compaction to finish…')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();

      // Even with defaultFollowUp === 'steer' and Ctrl+Enter flip, composer queues instead of steering.
      const textbox = screen.getByRole('textbox');
      fireEvent.keyDown(textbox, { key: 'Enter', ctrlKey: true });
      expect(onSteerPrompt).not.toHaveBeenCalled();
      expect(onQueuePrompt).toHaveBeenCalledWith('Queue me safely', []);
      expect(onSendNowQueuedRun).not.toHaveBeenCalled();
    } finally {
      window.localStorage.removeItem('kite_default_follow_up');
    }
  });
});

describe('threadTurnHelpers', () => {
  it('composeRewoundPrompt formats rewound and draft text correctly', () => {
    expect(composeRewoundPrompt('', 'rewound prompt')).toBe('rewound prompt');
    expect(composeRewoundPrompt('   ', 'rewound prompt')).toBe('rewound prompt');
    expect(composeRewoundPrompt('same text', 'same text')).toBe('same text');
    expect(composeRewoundPrompt('existing draft', 'rewound prompt')).toBe('existing draft\n\nrewound prompt');
  });

  it('changedFilesForTurn aggregates file changes from the last user turn', () => {
    const items: ChatItem[] = [
      {
        id: 'u1',
        kind: 'user',
        text: 'first prompt',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1,
        attachments: [],
      },
      {
        id: 'a1',
        kind: 'tool',
        filePath: 'src/file1.ts',
        toolKind: 'fileChange',
        addedLines: 5,
        removedLines: 2,
        text: '',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2,
        attachments: [],
      },
      {
        id: 'u2',
        kind: 'user',
        text: 'second prompt',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 3,
        attachments: [],
      },
      {
        id: 'a2',
        kind: 'tool',
        filePath: 'src/file2.ts',
        toolKind: 'fileChange',
        addedLines: 10,
        removedLines: 0,
        text: '',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 4,
        attachments: [],
      },
    ];

    const changed = changedFilesForTurn(items);
    expect(changed).toEqual([
      {
        path: 'src/file2.ts',
        additions: 10,
        deletions: 0,
      },
    ]);
  });

  it('changedFilesForTurn handles edit/delete/move toolKinds and unified diff fallback text', () => {
    const items: ChatItem[] = [
      {
        id: 'u1',
        kind: 'user',
        text: 'edit readme',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1,
        attachments: [],
      },
      {
        id: 'e1',
        kind: 'tool',
        filePath: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite\\README.md',
        toolKind: 'edit',
        text: '@@ -30,2 +30,2 @@\n-old line 1\n-old line 2\n+new line 1\n+new line 2\n',
        title: 'Edit README.md',
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2,
        attachments: [],
      },
    ];

    expect(changedFilesForTurn(items)).toEqual([
      {
        path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite\\README.md',
        additions: 2,
        deletions: 2,
      },
    ]);
  });

  it('changedFilesForTurn keeps edits across internal dispatch wakeups and composer history skips them', async () => {
    const { extractUserPromptHistory } = await import('./composer/composerTextHelpers');
    const envelope = [
      '[kite from="thread:child-1"]',
      'This is another agent, not the person.',
      'To reply: kite dispatch send thread:child-1 "<reply>"',
      'Irreversible and privileged actions still wait for the person.',
      'BODY:',
      'state: done',
    ].join('\n');
    const items = [
      {
        id: 'u1',
        kind: 'user' as const,
        text: 'Inspect and update readme',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1,
        attachments: [],
      },
      {
        id: 'edit-1',
        kind: 'tool' as const,
        filePath: 'README.md',
        toolKind: 'edit' as const,
        addedLines: 3,
        removedLines: 1,
        text: '',
        title: 'Edit README.md',
        detail: null,
        status: 'completed' as const,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2,
        attachments: [],
      },
      {
        id: 'u-wakeup',
        kind: 'user' as const,
        text: envelope,
        internalDispatch: true,
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 3,
        attachments: [],
      },
    ];

    expect(changedFilesForTurn(items)).toEqual([
      {
        path: 'README.md',
        additions: 3,
        deletions: 1,
      },
    ]);
    expect(extractUserPromptHistory(items)).toEqual(['Inspect and update readme']);
  });

  it('changedFilesForTurn aggregates current-turn subagent edits, deduplicates worktree paths, and skips prior-turn runs', () => {
    const items: ChatItem[] = [
      {
        id: 'u1',
        kind: 'user',
        text: 'Turn 1',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 100,
        attachments: [],
      },
      {
        id: 'sub-call-old',
        kind: 'tool',
        toolKind: 'subagent',
        title: 'Explorer',
        text: '',
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 110,
        attachments: [],
        subagentMeta: {
          subagentId: 'sub-old',
          childThreadId: 'child-old',
          action: 'spawn',
          role: 'Explorer',
          status: 'completed',
          stepCount: 1,
        },
      },
      {
        id: 'u2',
        kind: 'user',
        text: 'Turn 2',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 200,
        attachments: [],
      },
      {
        id: 'parent-edit',
        kind: 'tool',
        toolKind: 'edit',
        filePath: 'C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\src\\shared.ts',
        addedLines: 4,
        removedLines: 1,
        text: '',
        title: 'Edit shared.ts',
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 210,
        attachments: [],
      },
      {
        id: 'sub-call-cur',
        kind: 'tool',
        toolKind: 'subagent',
        title: 'Builder',
        text: '',
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 220,
        attachments: [],
        subagentMeta: {
          subagentId: 'sub-cur',
          childThreadId: 'child-cur',
          action: 'spawn',
          role: 'Builder',
          status: 'completed',
          stepCount: 2,
        },
      },
    ];

    const subagentRuns: SubagentRun[] = [
      {
        subagentId: 'sub-old',
        parentThreadId: 'thread-1',
        parentToolCallId: 'sub-call-old',
        childThreadId: 'child-old',
        role: 'Explorer',
        status: 'completed',
        stepCount: 1,
        items: [],
        changedFilesSummary: {
          filesCount: 1,
          addedLines: 99,
          removedLines: 10,
          paths: ['src/stale.ts'],
          files: [{ path: 'src/stale.ts', additions: 99, deletions: 10 }],
        },
        startedAtUnixMs: 110,
        updatedAtUnixMs: 150,
      },
      {
        subagentId: 'sub-cur',
        parentThreadId: 'thread-1',
        parentToolCallId: 'sub-call-cur',
        childThreadId: 'child-cur',
        role: 'Builder',
        status: 'completed',
        stepCount: 2,
        items: [],
        changedFilesSummary: {
          filesCount: 2,
          addedLines: 8,
          removedLines: 2,
          paths: [
            'C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\.kite\\worktrees\\subagent-abc\\src\\shared.ts',
            'src/subagent-only.ts',
          ],
          files: [
            {
              path: 'C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\.kite\\worktrees\\subagent-abc\\src\\shared.ts',
              additions: 3,
              deletions: 2,
            },
            { path: 'src/subagent-only.ts', additions: 5, deletions: 0 },
          ],
        },
        startedAtUnixMs: 220,
        updatedAtUnixMs: 260,
      },
      {
        subagentId: 'sub-inline-swarm',
        parentThreadId: 'thread-1',
        parentToolCallId: 'dispatch-subagent-swarm-1',
        childThreadId: 'child-swarm-1',
        role: 'Worker',
        status: 'completed',
        stepCount: 1,
        items: [
          {
            id: 'sw-edit-1',
            kind: 'tool',
            toolKind: 'fileChange',
            filePath: 'src/swarm-only.ts',
            addedLines: 6,
            removedLines: 1,
            text: '',
            title: 'Edit swarm-only.ts',
            detail: null,
            status: 'completed',
            streaming: false,
            exitCode: null,
            createdAtUnixMs: 240,
            attachments: [],
          },
        ],
        startedAtUnixMs: 230,
        updatedAtUnixMs: 250,
      },
    ];

    expect(
      changedFilesForTurn(items, { subagentRuns, workspaceName: 'Test Workspace' })
    ).toEqual([
      {
        path: 'C:\\Users\\PC\\Desktop\\Proyectos\\Test Workspace\\src\\shared.ts',
        additions: 7,
        deletions: 3,
      },
      {
        path: 'src/subagent-only.ts',
        additions: 5,
        deletions: 0,
      },
      {
        path: 'src/swarm-only.ts',
        additions: 6,
        deletions: 1,
      },
    ]);

    // Legacy summary fallback (paths without files[]) and start === 0 (no prior user messages)
    const legacyRuns: SubagentRun[] = [
      {
        subagentId: 'sub-legacy-single',
        parentThreadId: 'thread-1',
        parentToolCallId: 'c1',
        role: 'Worker',
        status: 'completed',
        stepCount: 1,
        items: [],
        changedFilesSummary: {
          filesCount: 1,
          addedLines: 11,
          removedLines: 4,
          paths: ['src/legacySingle.ts'],
        },
        startedAtUnixMs: 10,
        updatedAtUnixMs: 20,
      },
      {
        subagentId: 'sub-legacy-multi',
        parentThreadId: 'thread-1',
        parentToolCallId: 'c2',
        role: 'Worker 2',
        status: 'completed',
        stepCount: 1,
        items: [],
        changedFilesSummary: {
          filesCount: 2,
          addedLines: 8,
          removedLines: 2,
          paths: ['src/legacyA.ts', 'src/legacyB.ts'],
        },
        startedAtUnixMs: 12,
        updatedAtUnixMs: 22,
      },
    ];
    expect(changedFilesForTurn([], { subagentRuns: legacyRuns })).toEqual([
      { path: 'src/legacySingle.ts', additions: 11, deletions: 4 },
      { path: 'src/legacyA.ts', additions: 0, deletions: 0 },
      { path: 'src/legacyB.ts', additions: 0, deletions: 0 },
    ]);
  });

  it('renders AgentReflectionCard with Save to memory and Dismiss actions', async () => {
    const user = (await import('@testing-library/user-event')).default.setup();
    const { render, screen } = await import('@testing-library/react');
    const agentsIpc = await import('../../../lib/ipc/agents');
    const loadSpy = vi.spyOn(agentsIpc, 'loadAgentMind').mockResolvedValue({
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: '- Preference: Keep diffs small.',
      user: '',
      skills: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: 'rev-mem-1',
      userRevision: null,
      readIssues: [],
    });
    const writeSpy = vi.spyOn(agentsIpc, 'writeAgentMemory').mockResolvedValue({} as any);
    const { AgentReflectionCard } = await import('./AgentReflectionCard');
    const onDismiss = vi.fn();

    render(
      <AgentReflectionCard
        candidate={{
          agentId: 'agent-1',
          note: '- Convention: Use Vitest for unit tests.',
          summary: 'Use Vitest for unit tests.',
        }}
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByText(/Save learning to agent memory\?/i)).toBeInTheDocument();
    expect(screen.getByText(/Use Vitest for unit tests\./i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Save to memory/i }));

    expect(loadSpy).toHaveBeenCalledWith('agent-1');
    expect(writeSpy).toHaveBeenCalledWith(
      'agent-1',
      'memory',
      expect.stringContaining('- Convention: Use Vitest for unit tests.'),
      'structured',
      'rev-mem-1',
      true
    );
    expect(onDismiss).toHaveBeenCalled();

    loadSpy.mockRestore();
    writeSpy.mockRestore();
  });
});
