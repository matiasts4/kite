import { createElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatItemRow } from './ChatItemRow';
import { SingleThreadPane } from './SingleThreadPane';
import type { AutonomousActionLedgerEntry, ExtendedChatThread } from './types';
import type { ChatItem } from '../../../types';
import { invokeCommand } from '../../../lib/ipc/core';

vi.mock('../../../lib/toast', () => ({ toast: { error: vi.fn() } }));

vi.mock('../../../lib/ipc/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/core')>();
  return {
    ...actual,
    invokeCommand: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  return {
    ...actual,
    listWorkspaceBranches: vi.fn().mockResolvedValue({ branches: ['main'], current: 'main' }),
    switchWorkspaceBranch: vi.fn().mockResolvedValue({ branches: ['main'], current: 'main' }),
    createWorkspaceBranch: vi.fn().mockResolvedValue({ branches: ['main'], current: 'main' }),
    listConnections: vi.fn().mockResolvedValue([]),
  };
});

function createLedgerEntry(
  partial: Partial<AutonomousActionLedgerEntry> = {},
): AutonomousActionLedgerEntry {
  return {
    id: 'ledger-1',
    threadId: 'thread-auto-1',
    runId: 'run-auto-1',
    itemId: 'tool-1',
    toolName: 'edit_file',
    actionSummary: 'Edited src/app.ts',
    targetPath: 'src/app.ts',
    command: null,
    why: {
      decidingLayer: 'agent_default_mode',
      decidingLabel: 'agent mode',
      reason: 'Allowed under effective fullAccess.',
    },
    checkpointRef: 'refs/kite/checkpoints/thread-auto-1/run-auto-1',
    undoKind: 'checkpoint',
    undoTarget: 'refs/kite/checkpoints/thread-auto-1/run-auto-1',
    undoable: true,
    undone: false,
    undoneAtUnixMs: null,
    createdAtUnixMs: 1_700_000_000_000,
    ...partial,
  };
}

function createThread(partial: Partial<ExtendedChatThread> = {}): ExtendedChatThread {
  return {
    schemaVersion: 1,
    revision: '1',
    id: 'thread-auto-1',
    profileId: 'argos',
    provider: 'claude',
    title: 'Autonomous Edit Thread',
    items: [
      {
        id: 'u-1',
        kind: 'user',
        text: 'Refactor the greeting helper',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
        attachments: [],
      },
      {
        id: 'tool-1',
        kind: 'tool',
        toolName: 'edit_file',
        toolKind: 'edit',
        filePath: 'src/app.ts',
        text: 'Updated greeting helper',
        title: 'Edit src/app.ts',
        detail: 'src/app.ts',
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1001,
        attachments: [],
      },
      {
        id: 'a-1',
        kind: 'assistant',
        text: 'Done — updated src/app.ts.',
        title: null,
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1002,
        attachments: [],
      },
    ],
    mode: 'fullAccess',
    plan: false,
    model: null,
    status: 'idle',
    usage: { inputTokens: 10, outputTokens: 20, costUsd: 0 },
    workspaceId: 'ws-1',
    pinned: false,
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 1002,
    ...partial,
  };
}

const defaultPaneProps = {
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

describe('Autonomous action ledger & one-click Undo (S9)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders autonomous action item with deciding layer why and one-click Undo in ChatItemRow', async () => {
    const entry = createLedgerEntry();
    const onUndo = vi.fn().mockResolvedValue(undefined);
    const item: ChatItem & { autonomousAction?: AutonomousActionLedgerEntry } = {
      id: 'note-auto-1',
      kind: 'note',
      text: 'Edited src/app.ts',
      title: null,
      detail: null,
      status: 'completed',
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 1002,
      attachments: [],
      autonomousAction: entry,
    };

    render(
      <ChatItemRow
        item={item}
        threadId="thread-auto-1"
        onUndoAutonomousAction={onUndo}
      />,
    );

    expect(screen.getByText('Edited src/app.ts')).toBeInTheDocument();
    expect(screen.getByText('agent mode')).toBeInTheDocument();
    expect(screen.getByText('Allowed under effective fullAccess.')).toBeInTheDocument();

    const undoBtn = screen.getByRole('button', { name: /undo/i });
    expect(undoBtn).toBeEnabled();
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(onUndo).toHaveBeenCalledWith(
        'ledger-1',
        'refs/kite/checkpoints/thread-auto-1/run-auto-1',
      );
    });
  });

  it('keeps collapsed work groups clean without a bottom card stack and integrates inline Undo on expand', async () => {
    const entry = createLedgerEntry({
      why: {
        decidingLayer: 'thread_explicit_mode',
        decidingLabel: 'thread mode',
        reason: 'Allowed under effective fullAccess.',
      },
    });
    const mockedInvoke = vi.mocked(invokeCommand);
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'undo_autonomous_action') {
        return {
          restored: true,
          undoneEntryId: 'ledger-1',
          checkpointRef: 'refs/kite/checkpoints/thread-auto-1/run-auto-1',
          error: null,
        };
      }
      return null;
    });

    const thread = createThread({
      checkpointRef: 'refs/kite/checkpoints/thread-auto-1/run-auto-1',
      actionLedger: [entry],
    });

    const { container } = render(createElement(SingleThreadPane, { thread, ...defaultPaneProps }));

    // Never dumps a separate card stack at the bottom of the transcript.
    expect(screen.queryByTestId('autonomous-action-ledger')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /undo/i })).not.toBeInTheDocument();

    // Expanding the normal ChatWorkGroup reveals the inline quiet Undo control on the matching row.
    const workToggle = container.querySelector('.chat-work-group__toggle') as HTMLButtonElement;
    expect(workToggle).toBeTruthy();
    fireEvent.click(workToggle);

    expect(screen.getByTestId('autonomous-action-inline')).toBeInTheDocument();
    expect(screen.getByText('thread mode')).toBeInTheDocument();

    const undoBtn = screen.getByRole('button', { name: /undo/i });
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('undo_autonomous_action', {
        threadId: 'thread-auto-1',
        entryId: 'ledger-1',
        checkpointRef: 'refs/kite/checkpoints/thread-auto-1/run-auto-1',
      });
    });

    expect(await screen.findByText('Undone')).toBeInTheDocument();
  });

  it('surfaces inline undo error visibly when undo_autonomous_action fails', async () => {
    const entry = createLedgerEntry();
    const mockedInvoke = vi.mocked(invokeCommand);
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'undo_autonomous_action') {
        return {
          restored: false,
          error: 'The workspace folder is unavailable.',
        };
      }
      return null;
    });

    const thread = createThread({
      checkpointRef: 'refs/kite/checkpoints/thread-auto-1/run-auto-1',
      actionLedger: [entry],
    });

    const { container } = render(createElement(SingleThreadPane, { thread, ...defaultPaneProps }));
    const workToggle = container.querySelector('.chat-work-group__toggle') as HTMLButtonElement;
    expect(workToggle).toBeTruthy();
    fireEvent.click(workToggle);

    fireEvent.click(screen.getByRole('button', { name: /undo/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The workspace folder is unavailable.',
    );
    expect(screen.getByRole('button', { name: /undo/i })).toBeEnabled();
  });

  it('renders inline Undo on a standalone tool ChatItemRow without a bottom ledger card', async () => {
    const entry = createLedgerEntry();
    const onUndo = vi.fn().mockResolvedValue(undefined);
    const toolItem: ChatItem & { autonomousAction?: AutonomousActionLedgerEntry } = {
      id: 'tool-1',
      kind: 'tool',
      toolName: 'edit_file',
      toolKind: 'edit',
      filePath: 'src/app.ts',
      text: 'Updated greeting helper',
      title: 'Edit src/app.ts',
      detail: 'src/app.ts',
      status: 'completed',
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 1002,
      attachments: [],
      autonomousAction: entry,
    };

    render(
      <ChatItemRow
        item={toolItem}
        threadId="thread-auto-1"
        onUndoAutonomousAction={onUndo}
      />,
    );

    expect(screen.getByTestId('autonomous-action-inline')).toBeInTheDocument();
    expect(screen.getByText('agent mode')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /undo/i }));

    await waitFor(() => {
      expect(onUndo).toHaveBeenCalledWith(
        'ledger-1',
        'refs/kite/checkpoints/thread-auto-1/run-auto-1',
      );
    });
  });
});
