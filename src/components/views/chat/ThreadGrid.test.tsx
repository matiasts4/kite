import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionProvider } from '../../../motion/standard/context';
import { ThreadGrid } from './ThreadGrid';
import { createThreadLeaf, createThreadSplit } from './threadSplitTree';
import type { ExtendedChatThread } from './types';

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  return {
    ...actual,
    invokeCommand: vi.fn().mockResolvedValue(null),
    listWorkspaceBranches: vi.fn().mockResolvedValue({ branches: ['main'], current: 'main' }),
    switchWorkspaceBranch: vi.fn().mockResolvedValue({ branches: ['main'], current: 'main' }),
    createWorkspaceBranch: vi.fn().mockResolvedValue({ branches: ['main'], current: 'main' }),
    listConnections: vi.fn().mockResolvedValue([]),
  };
});

function createThread(id: string, title: string): ExtendedChatThread {
  return {
    schemaVersion: 1,
    revision: '1',
    id,
    profileId: null,
    provider: 'claude',
    title,
    items: [
      {
        id: `${id}-m1`,
        kind: 'user',
        text: `Prompt for ${title}`,
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
        attachments: [],
      },
    ],
    mode: 'acceptEdits',
    plan: false,
    model: null,
    status: 'idle',
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    workspaceId: 'ws-1',
    pinned: false,
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 1000,
  };
}

describe('ThreadGrid transitions', () => {
  afterEach(() => {
    cleanup();
  });

  it('crossfades single-pane thread swaps while marking exiting panes inert and hidden from assistive tech', () => {
    const t1 = createThread('t1', 'First Thread');
    const t2 = createThread('t2', 'Second Thread');
    const sharedProps = {
      focusedThreadId: 't1',
      threadsMap: { t1, t2 },
      isRunning: {},
      attachmentsMap: {},
      promptMap: {},
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      liveRunsCount: 0,
      dynamicModelsMap: {},
      activeDropdown: null,
      editingTitleId: null,
      titleInput: '',
      showHistoryPopover: false,
      knownThreadsList: [t1, t2],
      onFocusThread: vi.fn(),
      onClosePane: vi.fn(),
      onToggleSplit: vi.fn(),
      onToggleHistory: vi.fn(),
      onNewThread: vi.fn(),
      onSelectHistoryThread: vi.fn(),
      onPinThread: vi.fn(),
      onArchiveThread: vi.fn(),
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
      onDropdownToggle: vi.fn(),
      onUpdateConfig: vi.fn(),
      onApprovalDecision: vi.fn(),
    };

    const { rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(ThreadGrid, {
          ...sharedProps,
          gridThreadIds: ['t1'],
          focusedThreadId: 't1',
        })
      )
    );

    expect(screen.getByText('Prompt for First Thread')).toBeInTheDocument();
    const initialFirstCell = document.querySelector('[data-thread-grid-cell="t1"]') as HTMLElement | null;
    expect(initialFirstCell?.style.width).toBe('100%');
    expect(initialFirstCell?.style.height).toBe('100%');

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(ThreadGrid, {
          ...sharedProps,
          gridThreadIds: ['t2'],
          focusedThreadId: 't2',
        })
      )
    );

    expect(screen.getByText('Prompt for Second Thread')).toBeInTheDocument();
    const firstCell = document.querySelector('[data-thread-grid-cell="t1"]');
    const secondCell = document.querySelector('[data-thread-grid-cell="t2"]');
    expect(secondCell).not.toBeNull();
    expect(secondCell).toHaveAttribute('data-motion-present', 'true');
    if (firstCell) {
      expect(firstCell).toHaveAttribute('aria-hidden', 'true');
      expect((firstCell as HTMLElement & { inert: boolean }).inert).toBe(true);
    }
  });

  it('renders resizable split dividers, header Split Right/Down controls, and inline split picker pane', () => {
    const t1 = createThread('t1', 'First Thread');
    const t2 = createThread('t2', 'Second Thread');
    const t3 = createThread('t3', 'Third Thread');
    const onSplitLeaf = vi.fn();
    const onAssignThreadToLeaf = vi.fn();
    const onCreateNewThreadInLeaf = vi.fn();
    const onResizeSplit = vi.fn();
    const onCommitSplitLayout = vi.fn();
    const onEqualizePanes = vi.fn();
    const onSwapPane = vi.fn();
    const onToggleMaximizePane = vi.fn();
    const onCloseLeaf = vi.fn();

    const twoPaneTree = createThreadSplit(
      'vertical',
      [createThreadLeaf('t1', 'leaf-1'), createThreadLeaf('t2', 'leaf-2')],
      [0.5, 0.5],
      'split-root'
    );

    const sharedProps = {
      gridThreadIds: ['t1', 't2'],
      focusedThreadId: 't1',
      splitTree: twoPaneTree,
      focusedLeafId: 'leaf-1',
      threadsMap: { t1, t2, t3 },
      isRunning: {},
      attachmentsMap: {},
      promptMap: {},
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      liveRunsCount: 0,
      dynamicModelsMap: {},
      activeDropdown: null,
      editingTitleId: null,
      titleInput: '',
      showHistoryPopover: false,
      knownThreadsList: [t1, t2, t3],
      onFocusThread: vi.fn(),
      onClosePane: vi.fn(),
      onFocusLeaf: vi.fn(),
      onSplitLeaf,
      onCloseLeaf,
      onAssignThreadToLeaf,
      onCreateNewThreadInLeaf,
      onResizeSplit,
      onCommitSplitLayout,
      onEqualizePanes,
      onSwapPane,
      onToggleMaximizePane,
      onToggleSplit: vi.fn(),
      onToggleHistory: vi.fn(),
      onNewThread: vi.fn(),
      onSelectHistoryThread: vi.fn(),
      onPinThread: vi.fn(),
      onArchiveThread: vi.fn(),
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
      onDropdownToggle: vi.fn(),
      onUpdateConfig: vi.fn(),
      onApprovalDecision: vi.fn(),
    };

    const { rerender } = render(
      createElement(MotionProvider, null, createElement(ThreadGrid, sharedProps))
    );

    expect(screen.getByText('Prompt for First Thread')).toBeInTheDocument();
    expect(screen.getByText('Prompt for Second Thread')).toBeInTheDocument();

    const divider = screen.getByTestId('thread-split-divider');
    expect(divider).toHaveAttribute('role', 'separator');
    fireEvent.doubleClick(divider);
    expect(onEqualizePanes).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(onResizeSplit).toHaveBeenCalledWith('split-root', 0, 0.05);
    expect(onCommitSplitLayout).toHaveBeenCalledTimes(1);

    // Header Split Right button triggers vertical split on that leaf
    const splitRightButtons = screen.getAllByTestId('thread-split-right-btn');
    fireEvent.click(splitRightButtons[0]!);
    expect(onSplitLeaf).toHaveBeenCalledWith('leaf-1', 'vertical', null);

    // Header Split Menu offers Split Down, Swap Panes, Equalize Panes, Maximize Pane, Close Pane
    const splitMenuButtons = screen.getAllByTestId('thread-split-menu-btn');
    fireEvent.click(splitMenuButtons[0]!);
    const menu = screen.getByRole('menu', { name: 'Split layout menu' });
    expect(within(menu).getByRole('menuitem', { name: /Split Down/i })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /Swap Panes/i })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Split Down/i }));
    expect(onSplitLeaf).toHaveBeenCalledWith('leaf-1', 'horizontal', null);

    // Picker leaf renders search + New thread + Open badges
    const pickerTree = createThreadSplit(
      'vertical',
      [createThreadLeaf('t1', 'leaf-1'), createThreadLeaf(null, 'leaf-picker')],
      [0.5, 0.5],
      'split-picker'
    );
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(ThreadGrid, {
          ...sharedProps,
          gridThreadIds: ['t1'],
          splitTree: pickerTree,
          focusedLeafId: 'leaf-picker',
        })
      )
    );

    const picker = screen.getByTestId('thread-split-picker');
    expect(within(picker).getByText('Open')).toBeInTheDocument();
    fireEvent.change(within(picker).getByLabelText('Search threads to open in split'), {
      target: { value: 'Third' },
    });
    expect(within(picker).getByText('Third Thread')).toBeInTheDocument();
    fireEvent.click(within(picker).getByText('Third Thread'));
    expect(onAssignThreadToLeaf).toHaveBeenCalledWith('leaf-picker', 't3');

    fireEvent.click(within(picker).getByTestId('thread-split-picker-new'));
    expect(onCreateNewThreadInLeaf).toHaveBeenCalledWith('leaf-picker');

    fireEvent.click(within(picker).getByTestId('thread-split-picker-close'));
    expect(onCloseLeaf).toHaveBeenCalledWith('leaf-picker');
  });

  it('supports 5-zone thread drag drops while ignoring OS file drops', () => {
    const t1 = createThread('t1', 'First Thread');
    const t2 = createThread('t2', 'Second Thread');
    const onDropThreadOnLeaf = vi.fn();
    const singleTree = createThreadLeaf('t1', 'leaf-1');

    render(
      createElement(
        MotionProvider,
        null,
        createElement(ThreadGrid, {
          gridThreadIds: ['t1'],
          focusedThreadId: 't1',
          splitTree: singleTree,
          focusedLeafId: 'leaf-1',
          threadsMap: { t1, t2 },
          isRunning: {},
          attachmentsMap: {},
          promptMap: {},
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          liveRunsCount: 0,
          dynamicModelsMap: {},
          activeDropdown: null,
          editingTitleId: null,
          titleInput: '',
          showHistoryPopover: false,
          knownThreadsList: [t1, t2],
          onFocusThread: vi.fn(),
          onClosePane: vi.fn(),
          onDropThreadOnLeaf,
          onToggleSplit: vi.fn(),
          onToggleHistory: vi.fn(),
          onNewThread: vi.fn(),
          onSelectHistoryThread: vi.fn(),
          onPinThread: vi.fn(),
          onArchiveThread: vi.fn(),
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
          onDropdownToggle: vi.fn(),
          onUpdateConfig: vi.fn(),
          onApprovalDecision: vi.fn(),
        })
      )
    );

    const cell = document.querySelector('[data-thread-grid-cell="t1"]') as HTMLElement;
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // OS Files drag must not render split drop overlay
    const osDragOver = new MouseEvent('dragover', {
      bubbles: true,
      cancelable: true,
      clientX: 900,
      clientY: 300,
    });
    Object.defineProperty(osDragOver, 'dataTransfer', {
      value: { types: ['Files'], dropEffect: 'none', getData: () => '' },
    });
    fireEvent(cell, osDragOver);
    expect(screen.queryByText('Split right')).not.toBeInTheDocument();

    // Sidebar thread drag on right edge shows Split right overlay and drops cleanly
    const threadDragOver = new MouseEvent('dragover', {
      bubbles: true,
      cancelable: true,
      clientX: 920,
      clientY: 300,
    });
    Object.defineProperty(threadDragOver, 'dataTransfer', {
      value: { types: ['application/x-kite-thread'], dropEffect: 'none', getData: () => 't2' },
    });
    fireEvent(cell, threadDragOver);
    expect(screen.getByText('Split right')).toBeInTheDocument();

    const threadDrop = new MouseEvent('drop', {
      bubbles: true,
      cancelable: true,
      clientX: 920,
      clientY: 300,
    });
    Object.defineProperty(threadDrop, 'dataTransfer', {
      value: {
        types: ['application/x-kite-thread'],
        getData: (mime: string) => (mime === 'application/x-kite-thread' ? 't2' : ''),
      },
    });
    fireEvent(cell, threadDrop);
    expect(onDropThreadOnLeaf).toHaveBeenCalledWith('leaf-1', 't2', 'right');
  });
});
