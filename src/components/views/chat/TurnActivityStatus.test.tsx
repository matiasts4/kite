import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TurnActivityStatus } from './TurnActivityStatus';
import { SingleThreadPane } from './SingleThreadPane';
import { AgentChatSurface } from '../agents/AgentChatShell';
import type { ExtendedChatThread } from './types';
import type { ChatItem } from '../../../types';

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  return {
    ...actual,
    invokeCommand: vi.fn().mockResolvedValue(null),
    listWorkspaceBranches: vi.fn().mockResolvedValue({ branches: [], current: null }),
    switchWorkspaceBranch: vi.fn(),
    createWorkspaceBranch: vi.fn(),
    listConnections: vi.fn().mockResolvedValue([]),
  };
});

function thread(partial: Partial<ExtendedChatThread> = {}): ExtendedChatThread {
  return {
    schemaVersion: 1,
    revision: '1',
    id: 'thread-1',
    profileId: null,
    provider: 'grok',
    title: 'Thread',
    items: [],
    mode: 'acceptEdits',
    plan: false,
    model: null,
    status: 'running',
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    workspaceId: null,
    pinned: false,
    createdAtUnixMs: 1,
    updatedAtUnixMs: 1,
    ...partial,
  };
}

describe('TurnActivityStatus', () => {
  it('shows Working... with no brain and no bouncing dots until the provider sends something', () => {
    const { container, rerender } = render(<TurnActivityStatus running items={[]} />);
    expect(screen.getByText('Working…')).toBeInTheDocument();
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    expect(container.querySelector('.chat-turn-activity__thinking')).toBeNull();
    expect(container.querySelector('.chat-working-caption__stage')).toBeNull();
    expect(container.querySelector('.chat-working-row__dots')).toBeNull();
    expect(container.querySelector('[data-testid="agent-status-indicator"]')).toBeNull();
    const liveWord = container.querySelector('.chat-working-live');
    expect(liveWord?.textContent).toBe('Working…');
    expect(liveWord).toHaveClass('chat-working-shimmer');
    expect(container.querySelector('.chat-working-caption__clock')).toBeNull();

    const tool: ChatItem = {
      id: 'tool-1',
      kind: 'tool',
      text: '',
      title: 'Read src/main.ts',
      detail: 'src/main.ts',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: 1,
      attachments: [],
    };
    rerender(<TurnActivityStatus running items={[tool]} />);
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    expect(screen.getByText('Working…')).toBeInTheDocument();
    expect(container.querySelector('.chat-working-caption__stage')?.textContent).toMatch(/main\.ts/);
  });


  it('sweeps the word Working and leaves the clock still', () => {
    const started = Date.now() - 125_000;
    const { container } = render(
      <TurnActivityStatus
        running
        items={[{ kind: 'user', createdAtUnixMs: started }]}
      />,
    );
    const liveWord = container.querySelector('.chat-working-live');
    expect(liveWord?.textContent).toBe('Working');
    expect(liveWord).toHaveClass('chat-working-shimmer');
    expect(container.querySelector('.chat-working-caption__clock')?.textContent ?? '').toMatch(/^ · \d+m \d+s$/);
    expect(container.querySelector('.chat-working-caption__clock.chat-working-live')).toBeNull();
    expect(container.querySelector('.chat-working-caption__clock.chat-working-shimmer')).toBeNull();
    expect(container.querySelector('.chat-working-caption__stage.chat-working-shimmer')).toBeNull();
  });

  it('keeps approval waiting distinct from Thinking and Working', () => {
    render(
      <TurnActivityStatus
        running={false}
        pendingApproval={{ title: 'Bash', toolName: 'bash' }}
        items={[]}
      />,
    );
    expect(screen.getByText('Waiting for approval · Bash')).toBeInTheDocument();
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    expect(screen.queryByText(/Working/)).not.toBeInTheDocument();
  });

  it('shows Subagent role and Swarm working count in the live Working stage', () => {
    const subItem: ChatItem = {
      id: 'sub-1',
      kind: 'tool',
      text: '',
      title: 'Codebase Explorer',
      detail: 'Exploring src-tauri',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: 1,
      attachments: [],
      toolKind: 'subagent',
      subagentMeta: {
        subagentId: 'sub_1',
        action: 'spawn',
        role: 'Codebase Explorer',
        status: 'running',
        stepCount: 2,
      },
    };
    const { container, rerender } = render(
      <TurnActivityStatus running items={[{ kind: 'user', createdAtUnixMs: Date.now() - 4000 }, subItem]} />,
    );
    expect(container.querySelector('.chat-working-caption__stage')?.textContent).toBe('Subagent: Codebase Explorer');

    const swarmItem: ChatItem = {
      id: 'sw-1',
      kind: 'tool',
      text: '',
      title: 'Swarm @parser',
      detail: '',
      status: 'running',
      streaming: true,
      exitCode: null,
      createdAtUnixMs: 2,
      attachments: [],
      toolKind: 'swarm',
      swarmMeta: {
        swarmId: 'swarm_1',
        action: 'post_message',
        channel: 'main',
        postText: '@parser @verifier check build',
      },
    };
    rerender(
      <TurnActivityStatus
        running
        items={[{ kind: 'user', createdAtUnixMs: Date.now() - 4000 }, swarmItem]}
        swarmState={{
          title: 'Build Swarm',
          members: [
            { name: 'parser', state: 'working' },
            { name: 'verifier', state: 'working' },
            { name: 'idle', state: 'waiting' },
          ],
        }}
      />,
    );
    expect(container.querySelector('.chat-working-caption__stage')?.textContent).toBe('Swarm: 2 working');
  });

  it('reads You stopped after when the turn was interrupted', () => {
    render(
      <TurnActivityStatus running={false} interrupted durationSeconds={8} items={[]} />,
    );
    expect(screen.getByText('You stopped after 8.0s')).toBeInTheDocument();
  });

  it('uses fallbackStartUnixMs to keep the elapsed Working clock on tail-sliced threads', () => {
    const started = Date.now() - 95_000;
    const { container } = render(
      <TurnActivityStatus
        running
        items={[{ kind: 'tool', title: 'Read file', status: 'running', streaming: true }]}
        fallbackStartUnixMs={started}
      />,
    );
    expect(container.querySelector('.chat-working-live')?.textContent).toBe('Working');
    expect(container.querySelector('.chat-working-caption__clock')?.textContent ?? '').toMatch(/^ · 1m \d+s$/);
  });
});

describe('both transcript surfaces', () => {
  const runningThread = thread({
    items: [
      {
        id: 'user-1',
        kind: 'user',
        text: 'Ship the timer',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: Date.now() - 2000,
        attachments: [],
      },
    ],
  });

  it('shows the working line in the thread pane', () => {
    render(
      <SingleThreadPane
        thread={runningThread}
        workspaceId={null}
        isFocused
        isMulti={false}
        running
        prompt=""
        attachments={[]}
        liveRunsCount={0}
        dynamicModels={[]}
        editingTitleId={null}
        titleInput=""
        onFocus={() => undefined}
        onClosePane={() => undefined}
        onNewThread={() => undefined}
        onStartRename={() => undefined}
        onSaveRename={() => undefined}
        onChangeTitleInput={() => undefined}
        onCancelRename={() => undefined}
        onChangePrompt={() => undefined}
        onSend={() => undefined}
        onStop={() => undefined}
        onPickAttachments={() => undefined}
        onStageFiles={() => undefined}
        onStagePaths={() => undefined}
        onRemoveAttachment={() => undefined}
        onUpdateConfig={() => undefined}
        onApprovalDecision={() => undefined}
      />,
    );
    expect(document.querySelector('.chat-turn-activity__working')?.textContent ?? '').toMatch(/Working ·/);
    expect(document.querySelector('.chat-thread-header__clock')).toBeNull();
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    expect(screen.queryByText('Thinking…')).not.toBeInTheDocument();
  });

  it('shows the working line in the agent shell', () => {
    render(
      <AgentChatSurface
        agentId="agent-1"
        agentName="Builder"
        engineLabel="Grok"
        activeThread={runningThread}
        tabs={[]}
        selectedId={runningThread.id}
        isDraft={false}
        running
        prompt=""
        attachments={[]}
        totalTokens={0}
        dynamicModels={[]}
        onNew={() => undefined}
        onSelect={() => undefined}
        onRename={() => undefined}
        onArchive={() => undefined}
        onChangePrompt={() => undefined}
        onSend={() => undefined}
        onStop={() => undefined}
        onPickAttachments={() => undefined}
        onStageFiles={() => undefined}
        onStagePaths={() => undefined}
        onRemoveAttachment={() => undefined}
        onUpdateConfig={() => undefined}
      />,
    );
    expect(document.querySelector('.chat-turn-activity__working')?.textContent ?? '').toMatch(/Working ·/);
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    expect(screen.queryByText('Thinking…')).not.toBeInTheDocument();
  });
});
