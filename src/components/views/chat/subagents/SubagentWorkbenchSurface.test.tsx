import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SubagentRun } from '../../../../types';
import { SubagentWorkbenchSurface } from './SubagentWorkbenchSurface';

const chatIpcMocks = vi.hoisted(() => ({
  getThreadOrchestrationSnapshot: vi.fn(),
  loadChatThread: vi.fn(),
  getThreadSubagentDetail: vi.fn(),
  respondChatApproval: vi.fn(async () => undefined),
  stopSubagentRun: vi.fn(async () => ({ run: null })),
}));

vi.mock('../../../../lib/ipc', () => ({
  isTauriEnvironment: () => true,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock('../../../../lib/ipc/chat', () => ({
  getThreadOrchestrationSnapshot: chatIpcMocks.getThreadOrchestrationSnapshot,
  loadChatThread: chatIpcMocks.loadChatThread,
  getThreadSubagentDetail: chatIpcMocks.getThreadSubagentDetail,
  respondChatApproval: chatIpcMocks.respondChatApproval,
  stopSubagentRun: chatIpcMocks.stopSubagentRun,
}));

vi.mock('../MarkdownMessage', () => ({
  MarkdownMessage: ({ text }: { text: string }) => <div data-testid="surface-markdown">{text}</div>,
}));

vi.mock('../ChatItemRow', () => ({
  ChatItemRow: ({ item }: { item: { id: string; text: string } }) => (
    <div data-testid={`surface-step-${item.id}`}>{item.text}</div>
  ),
  ChatWorkGroup: ({ items }: { items: Array<{ id: string }> }) => (
    <div data-testid="surface-work-group">{items.length}</div>
  ),
  groupTranscriptRows: (items: Array<{ id: string; kind: string; text: string }>) =>
    items.map((item) => ({ kind: 'item' as const, item })),
  liveActivityRowIndex: () => -1,
}));

function makeRun(overrides: Partial<SubagentRun>): SubagentRun {
  return {
    subagentId: 'sub-1',
    parentThreadId: 't-main',
    parentToolCallId: 'call-1',
    role: 'Lead Reviewer',
    typeName: 'review',
    provider: 'claude',
    model: 'claude-sonnet-4-5',
    prompt: 'Line 1\nLine 2\nLine 3\nLine 4',
    status: 'completed',
    childThreadId: 'child-1',
    stepCount: 2,
    usage: { inputTokens: 1200, outputTokens: 800, costUsd: 0 },
    items: [
      {
        id: 'step-a',
        kind: 'assistant',
        text: 'All checks passed cleanly.',
        title: null,
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
        attachments: [],
      },
    ],
    startedAtUnixMs: 1000,
    updatedAtUnixMs: 5000,
    completedAtUnixMs: 5000,
    ...overrides,
  };
}

describe('SubagentWorkbenchSurface', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('loads thread runs, renders inline split surface with prompt/result/switcher, hides Open in tab, and closes cleanly', async () => {
    const parentRun = makeRun({ subagentId: 'sub-1', role: 'Lead Reviewer', childThreadId: 'child-1' });
    const nestedRun = makeRun({
      subagentId: 'sub-2',
      parentThreadId: 'child-1',
      role: 'Test Scout',
      status: 'running',
      childThreadId: 'child-2',
      items: [],
      completedAtUnixMs: null,
    });
    chatIpcMocks.getThreadOrchestrationSnapshot.mockResolvedValue({
      threadId: 't-main',
      status: 'running',
      subagentRuns: [parentRun, nestedRun],
      swarmState: null,
    });
    chatIpcMocks.getThreadSubagentDetail.mockImplementation(async (_tid: string, sid: string) =>
      sid === 'sub-2' ? nestedRun : parentRun,
    );

    const onSelectSubagent = vi.fn();
    const onClose = vi.fn();

    render(
      <SubagentWorkbenchSurface
        workspaceId="ws-1"
        threadId="t-main"
        subagentId="sub-1"
        onSelectSubagent={onSelectSubagent}
        onClose={onClose}
      />,
    );

    expect(await screen.findByTestId('workbench-subagent-surface')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-sheet-prompt')).toBeInTheDocument();
    expect(await screen.findByTestId('subagent-sheet-result')).toHaveTextContent('All checks passed cleanly.');
    expect(screen.queryByTestId('subagent-sheet-scrim')).toBeNull();

    // Switch to nested subagent via dropdown switcher.
    fireEvent.click(screen.getByTestId('subagent-sheet-switcher'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Test Scout/i }));
    await waitFor(() => {
      expect(onSelectSubagent).toHaveBeenCalledWith('sub-2', 'Test Scout', 'child-2');
    });
    expect(screen.getByTestId('subagent-sheet-stop')).toBeInTheDocument();

    // Open in tab button is removed; close remains.
    expect(screen.queryByTestId('subagent-sheet-open-tab')).toBeNull();

    fireEvent.click(screen.getByTestId('subagent-sheet-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(chatIpcMocks.loadChatThread).not.toHaveBeenCalled();
  });

  it('uses an opaque --menu-plate surface with no backdrop blur on the switcher dropdown', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const css = fs.readFileSync(
      path.resolve('src/components/views/chat/subagents/subagent-sheet.css'),
      'utf8',
    );
    const menuBlock = css.match(/\.subagent-sheet__menu\s*\{[^}]*\}/)?.[0] ?? '';
    expect(menuBlock).toContain('var(--menu-plate');
    expect(menuBlock).not.toContain('var(--glass-overlay-bg');
    expect(menuBlock).toContain('backdrop-filter: none;');
  });

  it('shows mission titles and functional role chips in header and switcher for Pack slug runs', async () => {
    const hunterRun = makeRun({
      subagentId: 'sub-h1',
      role: 'hunter',
      title: 'Fix draft tab spinner',
      typeName: 'antigravity',
      provider: 'antigravity',
      childThreadId: 'child-h1',
    });
    const sentinelRun = makeRun({
      subagentId: 'sub-s1',
      role: 'sentinel',
      title: null,
      typeName: 'antigravity',
      provider: 'antigravity',
      prompt: 'Audit IPC handler schemas.',
      childThreadId: 'child-s1',
    });
    chatIpcMocks.getThreadOrchestrationSnapshot.mockResolvedValue({
      threadId: 't-main',
      status: 'running',
      subagentRuns: [hunterRun, sentinelRun],
      swarmState: null,
    });
    chatIpcMocks.getThreadSubagentDetail.mockImplementation(async (_tid: string, sid: string) =>
      sid === 'sub-s1' ? sentinelRun : hunterRun,
    );

    const onSelectSubagent = vi.fn();
    render(
      <SubagentWorkbenchSurface
        workspaceId="ws-1"
        threadId="t-main"
        subagentId="sub-h1"
        onSelectSubagent={onSelectSubagent}
      />,
    );

    expect(await screen.findByText('Fix draft tab spinner')).toBeInTheDocument();
    expect(screen.getByText('Implementer')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('subagent-sheet-switcher'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Audit IPC handler schemas/i }));
    await waitFor(() => {
      expect(onSelectSubagent).toHaveBeenCalledWith('sub-s1', 'Audit IPC handler schemas', 'child-s1');
    });
    expect(screen.getByText('Reviewer')).toBeInTheDocument();
  });
});
