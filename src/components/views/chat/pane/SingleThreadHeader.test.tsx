import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SingleThreadHeader } from './SingleThreadHeader';
import type { ExtendedChatThread } from '../types';
import type { UseThreadBranchesResult } from './useThreadBranches';

vi.mock('../../../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => ({ nodes: [], loading: false, refresh: vi.fn() }),
}));

function makeThread(overrides: Partial<ExtendedChatThread> = {}): ExtendedChatThread {
  return {
    id: 'thread-1',
    title: 'Long conversation title duplicated in tab strip',
    provider: 'antigravity',
    workspaceId: 'ws-1',
    status: 'idle',
    ...overrides,
  } as ExtendedChatThread;
}

function makeBranchState(): UseThreadBranchesResult {
  return {
    isRepo: true,
    gitBranch: 'feat/linux-port-and-remote-nodes',
    branchesLoading: false,
    branchSearch: '',
    setBranchSearch: vi.fn(),
    branchDropdownOpen: false,
    setBranchDropdownOpen: vi.fn(),
    isCreatingBranch: false,
    setIsCreatingBranch: vi.fn(),
    newBranchInput: '',
    setNewBranchInput: vi.fn(),
    branchError: null,
    setBranchError: vi.fn(),
    branchDropdownRef: { current: null },
    filteredBranches: ['main', 'feat/linux-port-and-remote-nodes'],
    loadBranches: vi.fn(),
    handleSwitchBranch: vi.fn(),
    handleCreateBranch: vi.fn(),
  } as unknown as UseThreadBranchesResult;
}

describe('SingleThreadHeader — Center Workbench sub-bar deduplication', () => {
  it('omits duplicate thread title and split buttons inside workbench sub-bar while preserving project, branch, and compact rename', () => {
    const onStartRename = vi.fn();
    const onSplit = vi.fn();

    render(
      <div className="app-frame" data-workbench-top-chrome="true">
        <SingleThreadHeader
          thread={makeThread()}
          effectiveWorkspaceName="kite"
          workspaces={[{ id: 'ws-1', name: 'kite' }]}
          currentWorkspaceId="ws-1"
          onSelectWorkspace={vi.fn()}
          branchState={makeBranchState()}
          editingTitleId={null}
          titleInput=""
          onStartRename={onStartRename}
          onSaveRename={vi.fn()}
          onChangeTitleInput={vi.fn()}
          onCancelRename={vi.fn()}
          onRegenerateTitle={vi.fn()}
          providerMeta={{ engineId: 'antigravity', label: 'Antigravity' }}
          currentModelName="Gemini 3.1 Pro"
          running={false}
          isMulti={false}
          onSplit={onSplit}
          onClosePane={vi.fn()}
        />
      </div>
    );

    const header = screen.getByRole('toolbar');
    expect(header).toHaveAttribute('data-workbench-subbar', 'true');

    // Project and Branch remain readable; duplicate title text and split controls are omitted
    expect(screen.getByText('kite')).toBeInTheDocument();
    expect(screen.getByText('feat/linux-port-and-remote-nodes')).toBeInTheDocument();
    expect(screen.queryByText('Long conversation title duplicated in tab strip')).toBeNull();
    expect(screen.queryByTestId('thread-split-right-btn')).toBeNull();
    expect(screen.queryByTestId('thread-split-menu-btn')).toBeNull();

    // Compact rename icon button still triggers inline rename cleanly
    fireEvent.click(screen.getByTestId('thread-subbar-rename-btn'));
    expect(onStartRename).toHaveBeenCalledWith(
      'thread-1',
      'Long conversation title duplicated in tab strip'
    );
  });

  it('keeps full title and split controls when mounted outside the workbench top-chrome frame', () => {
    render(
      <div className="app-frame">
        <SingleThreadHeader
          thread={makeThread()}
          effectiveWorkspaceName="kite"
          workspaces={[{ id: 'ws-1', name: 'kite' }]}
          currentWorkspaceId="ws-1"
          onSelectWorkspace={vi.fn()}
          branchState={makeBranchState()}
          editingTitleId={null}
          titleInput=""
          onStartRename={vi.fn()}
          onSaveRename={vi.fn()}
          onChangeTitleInput={vi.fn()}
          onCancelRename={vi.fn()}
          providerMeta={{ engineId: 'antigravity', label: 'Antigravity' }}
          currentModelName="Gemini 3.1 Pro"
          running={false}
          isMulti={false}
          onSplit={vi.fn()}
          onClosePane={vi.fn()}
        />
      </div>
    );

    expect(screen.getByText('Long conversation title duplicated in tab strip')).toBeInTheDocument();
    expect(screen.getByTestId('thread-split-right-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-subbar-rename-btn')).toBeNull();
    // Redundant top model pill is removed from SingleThreadHeader
    expect(screen.queryByText('Gemini 3.1 Pro')).toBeNull();
    expect(document.querySelector('.chat-thread-header__model')).toBeNull();
    // Redundant top-right status circle beside Port to node is removed; status lives on data-thread-status
    expect(document.querySelector('.chat-thread-header__status')).toBeNull();
    expect(screen.getByRole('toolbar')).toHaveAttribute('data-thread-status', 'idle');
  });

  it('exposes data-thread-status="running" without rendering a redundant header status indicator while running', () => {
    render(
      <div className="app-frame">
        <SingleThreadHeader
          thread={makeThread({ status: 'running' })}
          effectiveWorkspaceName="kite"
          workspaces={[{ id: 'ws-1', name: 'kite' }]}
          currentWorkspaceId="ws-1"
          onSelectWorkspace={vi.fn()}
          branchState={makeBranchState()}
          editingTitleId={null}
          titleInput=""
          onStartRename={vi.fn()}
          onSaveRename={vi.fn()}
          onChangeTitleInput={vi.fn()}
          onCancelRename={vi.fn()}
          providerMeta={{ engineId: 'antigravity', label: 'Antigravity' }}
          currentModelName="Gemini 3.1 Pro"
          running={true}
          isMulti={false}
          onSplit={vi.fn()}
          onClosePane={vi.fn()}
        />
      </div>
    );

    const header = screen.getByRole('toolbar');
    expect(header).toHaveAttribute('data-thread-status', 'running');
    expect(document.querySelector('.chat-thread-header__status')).toBeNull();
    expect(document.querySelector('[data-testid="agent-status-indicator"]')).toBeNull();
  });
});
