import { createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { MotionProvider } from '../../../motion/standard/context';
import { toast } from '../../../lib/toast';
import { AgentChatSurface, INITIAL_VISIBLE_AGENT_ROWS } from './AgentChatShell';
import { setApprovalPlacement } from '../chat/approvalPlacement';
import type { ExtendedChatThread } from '../chat/types';
import * as ipc from '../../../lib/ipc';
import * as ipcCore from '../../../lib/ipc/core';
import { voiceSessionStore } from '../../../lib/operator/voice/voiceSessionStore';
import { saveVoiceCallReceipt, VOICE_CALL_RECEIPTS_STORAGE_KEY } from '../../../lib/operator/voice/voiceCallReceipts';
import { mergeTimeline, voiceTurnsToChatItems, flushPendingVoiceTranscriptTail } from '../chat/voiceTranscript';

vi.mock('../../../lib/toast', () => ({ toast: { error: vi.fn() } }));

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

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (cmd: string, args?: Record<string, unknown>) =>
    ipc.invokeCommand(cmd, args),
  isTauriEnvironment: vi.fn(() => false),
}));

function createAgentThread(id: string, title: string): ExtendedChatThread {
  return {
    schemaVersion: 1,
    revision: '1',
    id,
    profileId: 'agent-1',
    provider: 'claude',
    title,
    items: [
      {
        id: `${id}-m1`,
        kind: 'user',
        text: `Agent prompt for ${title}`,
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

describe('AgentChatSurface thread transitions', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('crossfades transcript swaps between agent tabs and isolates exiting transcript panes', () => {
    const t1 = createAgentThread('agent-t1', 'First Tab');
    const t2 = createAgentThread('agent-t2', 'Second Tab');
    const baseProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      tabs: [
        { id: t1.id, title: t1.title },
        { id: t2.id, title: t2.title },
      ],
      isDraft: false,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
    };

    const { rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          activeThread: t1,
          selectedId: t1.id,
        })
      )
    );

    expect(screen.getByText('Agent prompt for First Tab')).toBeInTheDocument();

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          activeThread: t2,
          selectedId: t2.id,
        })
      )
    );

    expect(screen.getByText('Agent prompt for Second Tab')).toBeInTheDocument();
    const transcripts = Array.from(document.querySelectorAll('.chat-transcript'));
    const presentTranscript = transcripts.find((el) => el.getAttribute('data-motion-present') === 'true');
    const exitingTranscript = transcripts.find((el) => el.getAttribute('data-motion-present') === 'false');
    expect(presentTranscript).toBeDefined();
    if (exitingTranscript) {
      expect(exitingTranscript).toHaveAttribute('aria-hidden', 'true');
      expect((exitingTranscript as HTMLElement & { inert: boolean }).inert).toBe(true);
    }
  });

  it('queues messages while agent is running and preserves queuedRuns across tab switches', () => {
    const onQueuePrompt = vi.fn();
    const onSendNowQueuedRun = vi.fn();
    const t1: ExtendedChatThread = {
      ...createAgentThread('agent-t1', 'First Tab'),
      status: 'running',
      queuedRuns: [{ id: 'aq-1', text: 'Follow-up after current task' }],
    };
    const t2 = createAgentThread('agent-t2', 'Second Tab');
    const baseProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      tabs: [
        { id: t1.id, title: t1.title, running: true },
        { id: t2.id, title: t2.title, running: false },
      ],
      isDraft: false,
      running: true,
      prompt: 'Second queued instruction',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onQueuePrompt,
      onSendNowQueuedRun,
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
    };

    const { rerender, container } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          activeThread: t1,
          selectedId: t1.id,
        })
      )
    );

    const queueRegion = screen.getByRole('region', { name: 'Queued messages' });
    expect(container.querySelector('.kite-composer-shell')?.contains(queueRegion)).toBe(true);
    expect(queueRegion).toHaveAttribute('data-slot', 'queued-runs-card');
    expect(within(queueRegion).getByText('Queued Messages')).toBeInTheDocument();
    expect(queueRegion.querySelector('.queued-runs__count')?.textContent?.trim()).toBe('1');
    expect(within(queueRegion).getByText('Follow-up after current task')).toBeInTheDocument();

    const queueBtn = screen.getByRole('button', { name: 'Queue' });
    fireEvent.click(queueBtn);
    expect(onQueuePrompt).toHaveBeenCalledWith('Second queued instruction', []);

    // Switch to Tab 2 and back to Tab 1 -> queued item is still displayed
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          running: false,
          prompt: '',
          activeThread: t2,
          selectedId: t2.id,
        })
      )
    );
    expect(screen.queryByRole('region', { name: 'Queued messages' })).not.toBeInTheDocument();

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          running: true,
          prompt: '',
          activeThread: t1,
          selectedId: t1.id,
        })
      )
    );
    expect(screen.getByText('Follow-up after current task')).toBeInTheDocument();
  });

  it('toasts generic process failures once per occurrence in Agent Chat and docks network drop banners', () => {
    vi.mocked(toast.error).mockClear();
    const failedThread: ExtendedChatThread = {
      ...createAgentThread('agent-err-t1', 'Failed Tab'),
      updatedAtUnixMs: 5000,
      turnFailure: {
        kind: 'processError',
        message: 'Provider process exited with status 1: unexpected payload',
      },
    };
    const { unmount } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Builder',
          engineLabel: 'Claude',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          tabs: [{ id: failedThread.id, title: failedThread.title }],
          selectedId: failedThread.id,
          activeThread: failedThread,
          isDraft: false,
          running: false,
          prompt: '',
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onChangePrompt: vi.fn(),
          onSend: vi.fn(),
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig: vi.fn(),
          onApprovalDecision: vi.fn(),
        })
      )
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('docks usageLimit and authRequired banners above composer in Agent Chat and resets dismissal across tabs', () => {
    vi.mocked(toast.error).mockClear();
    const usageTab: ExtendedChatThread = {
      ...createAgentThread('agent-usage-t1', 'Usage Tab'),
      provider: 'antigravity',
      turnFailure: {
        kind: 'usageLimit',
        message: 'Quota reached on model',
        resetAtUnixMs: null,
      },
    };
    const authTab: ExtendedChatThread = {
      ...createAgentThread('agent-auth-t2', 'Auth Tab'),
      provider: 'antigravity',
      turnFailure: {
        kind: 'authRequired',
        message: 'Please sign in again',
      },
    };
    const onSend = vi.fn();
    const sharedProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      tabs: [
        { id: usageTab.id, title: usageTab.title },
        { id: authTab.id, title: authTab.title },
      ],
      isDraft: false,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend,
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
      onApprovalDecision: vi.fn(),
    };

    const { rerender, unmount } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...sharedProps,
          selectedId: usageTab.id,
          activeThread: usageTab,
        })
      )
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Usage limit reached');
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Resume now' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...sharedProps,
          selectedId: authTab.id,
          activeThread: authTab,
        })
      )
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Sign-in required');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    unmount();
  });

  it('avoids duplicate queue rows when onQueuePrompt is provided, restores unsent draft on edit+save, and steers any provider while running', async () => {
    const { voiceSessionStore } = await import('../../../lib/operator/voice/voiceSessionStore');
    voiceSessionStore.stopSession();
    const onQueuePrompt = vi.fn();
    const onUpdateQueuedRuns = vi.fn();
    const onSteerPrompt = vi.fn();
    const onUpdateConfig = vi.fn();
    const onNew = vi.fn().mockResolvedValue('agent-voice-thread-new');
    const activeThread: ExtendedChatThread = {
      ...createAgentThread('agent-steer-t1', 'Busy Tab'),
      provider: 'antigravity',
      status: 'running',
      queuedRuns: [{ id: 'aq-canonical', text: 'First queued' }],
    };

    function AgentQueueHarness() {
      const [prompt, setPrompt] = useState('Unsent agent draft');
      const [attachments, setAttachments] = useState<any[]>([]);
      return createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Builder',
          engineLabel: 'Antigravity',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          tabs: [{ id: activeThread.id, title: activeThread.title, running: true }],
          selectedId: activeThread.id,
          activeThread,
          isDraft: false,
          running: true,
          prompt,
          attachments,
          totalTokens: 0,
          dynamicModels: [],
          onNew,
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onChangePrompt: setPrompt,
          onSetAttachments: setAttachments,
          onSend: vi.fn(),
          onQueuePrompt,
          onUpdateQueuedRuns,
          onSteerPrompt,
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig,
        }),
      );
    }

    render(createElement(AgentQueueHarness));

    // Edit queued message and save -> restores 'Unsent agent draft'
    const queueRegion = screen.getByRole('region', { name: 'Queued messages' });
    fireEvent.click(within(queueRegion).getByRole('button', { name: 'Edit' }));
    const textbox = screen.getByRole('textbox');
    expect(textbox).toHaveValue('First queued');
    fireEvent.change(textbox, { target: { value: 'Updated queued' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onUpdateQueuedRuns).toHaveBeenCalledWith(
      [{ id: 'aq-canonical', text: 'Updated queued' }],
      undefined,
    );
    expect(screen.getByRole('textbox')).toHaveValue('Unsent agent draft');

    // Queueing delegates to onQueuePrompt without inflating local queue count
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    expect(onQueuePrompt).toHaveBeenCalledWith('Unsent agent draft', []);
    expect(queueRegion.querySelector('.queued-runs__count')?.textContent?.trim()).toBe('1');

    // Ctrl+Enter steers even on antigravity while running
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Steer antigravity agent' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ctrlKey: true });
    expect(onSteerPrompt).toHaveBeenCalledWith('Steer antigravity agent', []);

    // Config controls remain enabled while running
    expect(screen.getByRole('combobox', { name: /model/i })).not.toBeDisabled();

    // Launching Voice Mode while running opens a fresh voice thread via onNew
    fireEvent.click(screen.getByLabelText('Start voice session'));
    await waitFor(() => {
      expect(onNew).toHaveBeenCalledTimes(1);
      expect(voiceSessionStore.getSnapshot().boundThreadId).toBe('agent-voice-thread-new');
    });
    voiceSessionStore.stopSession();
  });
});

describe('AgentChatSurface chrome hygiene (S6)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    resetAppLocaleForTests();
  });

  it('omits Teammate inbox chrome and never polls agent_message_inbox', async () => {
    const ipc = await import('../../../lib/ipc');
    vi.mocked(ipc.invokeCommand).mockResolvedValue(null);

    const t1 = createAgentThread('agent-no-inbox-t1', 'First Tab');
    render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Builder',
          engineLabel: 'Antigravity',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          activeThread: t1,
          tabs: [{ id: t1.id, title: t1.title }],
          selectedId: t1.id,
          isDraft: false,
          running: false,
          prompt: '',
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onChangePrompt: vi.fn(),
          onSend: vi.fn(),
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig: vi.fn(),
        })
      )
    );

    expect(screen.queryByText(/Teammate inbox/i)).not.toBeInTheDocument();
    expect(document.querySelector('.agent-inbox-strip')).toBeNull();
    expect(ipc.invokeCommand).not.toHaveBeenCalledWith('agent_message_inbox', expect.anything());
  });

  it('renders voice turns in AgentChatSurface and exits draft hero (T20)', async () => {
    const { voiceSessionStore } = await import('../../../lib/operator/voice/voiceSessionStore');
    voiceSessionStore.stopSession();
    voiceSessionStore.clearThreadVoiceTurns('agent-voice-t1');

    const t1 = createAgentThread('agent-voice-t1', 'Sesión de voz');
    voiceSessionStore.startSession('agent-voice-t1', 'thread');
    voiceSessionStore.addThreadVoiceTurn('agent-voice-t1', {
      turnId: 'vt-agent-1',
      userPrompt: 'Revisemos los próximos pasos del ODD',
      source: 'voz',
      reply: 'Propongo empezar definiendo el ODD de orquestación.',
      createdAt: Date.now(),
    });

    try {
      render(
        createElement(
          MotionProvider,
          null,
          createElement(AgentChatSurface, {
            agentId: 'agent-1',
            agentName: 'Builder',
            engineLabel: 'Claude',
            workspaceId: 'ws-1',
            workspaceName: 'Workspace',
            workspaces: [{ id: 'ws-1', name: 'Workspace' }],
            activeThread: t1,
            tabs: [{ id: t1.id, title: t1.title }],
            selectedId: t1.id,
            isDraft: true,
            running: false,
            prompt: '',
            attachments: [],
            totalTokens: 0,
            dynamicModels: [],
            onNew: vi.fn(),
            onSelect: vi.fn(),
            onRename: vi.fn(),
            onArchive: vi.fn(),
            onChangePrompt: vi.fn(),
            onSend: vi.fn(),
            onStop: vi.fn(),
            onPickAttachments: vi.fn(),
            onStageFiles: vi.fn(),
            onStagePaths: vi.fn(),
            onRemoveAttachment: vi.fn(),
            onUpdateConfig: vi.fn(),
          })
        )
      );

      expect(screen.getByText('Revisemos los próximos pasos del ODD')).toBeInTheDocument();
      expect(screen.getByText('Propongo empezar definiendo el ODD de orquestación.')).toBeInTheDocument();
      expect(screen.queryByText('What should we build?')).not.toBeInTheDocument();
    } finally {
      voiceSessionStore.stopSession();
      voiceSessionStore.clearThreadVoiceTurns('agent-voice-t1');
    }
  });

  it('renders Thread AutoPilot bar in AgentChatSurface and wires thread prompt submission', () => {
    const t1 = createAgentThread('agent-auto-t1', 'Auto Thread');
    render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Orion',
          engineLabel: 'Antigravity',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          activeThread: t1,
          tabs: [{ id: t1.id, title: t1.title }],
          selectedId: t1.id,
          isDraft: false,
          running: false,
          prompt: '',
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onChangePrompt: vi.fn(),
          onSend: vi.fn(),
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig: vi.fn(),
        })
      )
    );

    expect(screen.queryByText('Thread Autonomy')).not.toBeInTheDocument();
    const autoBtn = screen.getByRole('button', { name: /^Auto$/i });
    expect(autoBtn).toBeInTheDocument();
    expect(autoBtn.closest('.agent-chat-header__auto-slot')).not.toBeNull();

    fireEvent.click(screen.getByTestId('agent-chat-more-btn'));
    const moreMenu = screen.getByTestId('agent-chat-more-menu');
    expect(within(moreMenu).getByTestId('agent-chat-more-auto')).toHaveTextContent('Auto');
    expect(within(moreMenu).getByTestId('agent-chat-more-archived')).toHaveTextContent(
      'Archived chats'
    );
  });

  it('mounts AgentReflectionCard in transcript, resets dismissal across threads, and opens thread via header action', async () => {
    const t1: ExtendedChatThread = {
      ...createAgentThread('agent-reflect-t1', 'Reflect One'),
      reflectionCandidate: {
        agentId: 'agent-1',
        note: 'Always run cargo check before pushing.',
        summary: 'Pre-push cargo check rule',
      },
    };
    const t2: ExtendedChatThread = {
      ...createAgentThread('agent-reflect-t2', 'Reflect Two'),
      reflectionCandidate: {
        agentId: 'agent-1',
        note: 'Always run cargo check before pushing.',
        summary: 'Pre-push cargo check rule',
      },
    };
    const sharedProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Antigravity',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      tabs: [
        { id: t1.id, title: t1.title },
        { id: t2.id, title: t2.title },
      ],
      isDraft: false,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
    };

    const selectThreadListener = vi.fn();
    window.addEventListener('kite:select-thread', selectThreadListener);

    try {
      const { rerender } = render(
        createElement(
          MotionProvider,
          null,
          createElement(AgentChatSurface, {
            ...sharedProps,
            selectedId: t1.id,
            activeThread: t1,
          })
        )
      );

      expect(screen.getByRole('region', { name: 'Memory reflection suggestion' })).toBeInTheDocument();
      expect(screen.getByText('Pre-push cargo check rule')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('agent-chat-more-btn'));
      const openThreadBtn = screen.getByRole('menuitem', { name: 'Open in Thread' });
      expect(openThreadBtn).toHaveClass('agent-chat-more__item');
      expect(openThreadBtn).not.toHaveClass('chrome-button');

      const fsSpecifier = ['node', 'fs'].join(':');
      const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
        readFileSync: (filePath: string, encoding: 'utf8') => string;
      };
      const surfaceCss = fsMod.readFileSync(
        'src/components/views/agents/agent-surface.css',
        'utf8'
      );
      expect(surfaceCss).toMatch(/\.agent-pane__header--unified[\s\S]*?height:\s*44px/s);
      expect(surfaceCss).toMatch(
        /\.agent-chat-switcher__popover\s*\{[^}]*border-radius:\s*var\(--card-radius\)/s
      );
      expect(surfaceCss).toMatch(
        /\.pane\.agent-pane[^{]*\{[^}]*backdrop-filter:\s*none/s
      );
      expect(surfaceCss).not.toMatch(/\.pane\.agent-pane[^{]*\{[^}]*backdrop-filter:\s*var\(--glass-blur\)/s);

      fireEvent.click(openThreadBtn);
      expect(selectThreadListener).toHaveBeenCalledTimes(1);
      expect((selectThreadListener.mock.calls[0][0] as CustomEvent).detail).toEqual({
        threadId: t1.id,
        mode: 'chat',
      });

      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.queryByRole('region', { name: 'Memory reflection suggestion' })).not.toBeInTheDocument();

      // Switching tabs resets dismissal
      rerender(
        createElement(
          MotionProvider,
          null,
          createElement(AgentChatSurface, {
            ...sharedProps,
            selectedId: t2.id,
            activeThread: t2,
          })
        )
      );
      expect(screen.getByRole('region', { name: 'Memory reflection suggestion' })).toBeInTheDocument();
    } finally {
      window.removeEventListener('kite:select-thread', selectThreadListener);
    }
  });

  it('windows long agent transcripts to INITIAL_VISIBLE_AGENT_ROWS and expands on Show earlier messages', () => {
    expect(INITIAL_VISIBLE_AGENT_ROWS).toBe(48);

    const buildLongAgentThread = (id: string, totalMessages: number): ExtendedChatThread => {
      const items = Array.from({ length: totalMessages }, (_, idx) => {
        const n = idx + 1;
        return {
          id: `${id}-msg-${n}`,
          kind: (n % 2 === 1 ? 'user' : 'assistant') as 'user' | 'assistant',
          text: `${id} entry #${n}`,
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1000 + n,
          attachments: [],
        };
      });
      return {
        ...createAgentThread(id, `Thread ${id}`),
        items,
      };
    };

    const longThreadA = buildLongAgentThread('long-a', 120);
    const longThreadB = buildLongAgentThread('long-b', 100);
    const sharedProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      tabs: [
        { id: longThreadA.id, title: longThreadA.title },
        { id: longThreadB.id, title: longThreadB.title },
      ],
      isDraft: false,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
    };

    const { rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...sharedProps,
          selectedId: longThreadA.id,
          activeThread: longThreadA,
        })
      )
    );

    // Only tail 48 rows are rendered initially
    expect(screen.queryByText('long-a entry #1')).not.toBeInTheDocument();
    expect(screen.queryByText('long-a entry #72')).not.toBeInTheDocument();
    expect(screen.getByText('long-a entry #73')).toBeInTheDocument();
    expect(screen.getByText('long-a entry #120')).toBeInTheDocument();

    const showEarlierBtn = screen.getByRole('button', {
      name: 'Show earlier messages (48 of 120 shown)',
    });
    expect(showEarlierBtn).toHaveClass('rounded-control');
    expect(showEarlierBtn.style.borderRadius).toBe('var(--control-radius)');
    expect(showEarlierBtn.style.height).toBe('var(--control-row)');

    fireEvent.click(showEarlierBtn);

    expect(screen.getByText('long-a entry #1')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Show earlier messages/i })
    ).not.toBeInTheDocument();

    // Switching to another long thread resets the visible window back to 48 rows
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...sharedProps,
          selectedId: longThreadB.id,
          activeThread: longThreadB,
        })
      )
    );

    expect(screen.queryByText('long-b entry #1')).not.toBeInTheDocument();
    expect(screen.getByText('long-b entry #53')).toBeInTheDocument();
    expect(screen.getByText('long-b entry #100')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Show earlier messages (48 of 100 shown)' })
    ).toBeInTheDocument();
  });

  it('loads the entire agent conversation in a single click (>248 rows and backend tail-sliced threads)', () => {
    const buildItems = (id: string, start: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const n = start + idx;
        return {
          id: `${id}-msg-${n}`,
          kind: (n % 2 === 1 ? 'user' : 'assistant') as 'user' | 'assistant',
          text: `${id} entry #${n}`,
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1000 + n,
          attachments: [],
        };
      });

    const veryLongThread: ExtendedChatThread = {
      ...createAgentThread('very-long', 'Very Long'),
      items: buildItems('very-long', 1, 320),
      hasEarlierItems: false,
      loadedFromIndex: 0,
      totalItemsCount: 320,
    };
    const tailSlicedThread: ExtendedChatThread = {
      ...createAgentThread('tail-agent', 'Tail Agent'),
      items: buildItems('tail-agent', 261, 40),
      hasEarlierItems: true,
      loadedFromIndex: 260,
      totalItemsCount: 300,
    };
    const onEnsureFullHydrated = vi.fn().mockResolvedValue(undefined);
    const sharedProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      tabs: [
        { id: veryLongThread.id, title: veryLongThread.title },
        { id: tailSlicedThread.id, title: tailSlicedThread.title },
      ],
      isDraft: false,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
      onEnsureFullHydrated,
    };

    const { rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...sharedProps,
          selectedId: veryLongThread.id,
          activeThread: veryLongThread,
        })
      )
    );

    expect(screen.queryByText('very-long entry #1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Show earlier messages/i }));
    expect(screen.getByText('very-long entry #1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show earlier messages/i })).not.toBeInTheDocument();

    // Switch to a backend tail-sliced thread (40 rows loaded <= 48 window, hasEarlierItems = true)
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...sharedProps,
          selectedId: tailSlicedThread.id,
          activeThread: tailSlicedThread,
        })
      )
    );

    const tailBtn = screen.getByRole('button', { name: /Show earlier messages \(40 of 300 shown\)/i });
    fireEvent.click(tailBtn);
    expect(onEnsureFullHydrated).toHaveBeenCalledTimes(1);

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...sharedProps,
          selectedId: tailSlicedThread.id,
          activeThread: {
            ...tailSlicedThread,
            items: buildItems('tail-agent', 1, 300),
            hasEarlierItems: false,
            loadedFromIndex: 0,
            totalItemsCount: 300,
          },
        })
      )
    );

    expect(screen.getByText('tail-agent entry #1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show earlier messages/i })).not.toBeInTheDocument();
  });

  it('renders the agent living AgentAvatar hero in draft state and tracks composer curious mood', () => {
    const draftProps = {
      agentId: 'agent-orion',
      agentName: 'Orion',
      agentAvatar: JSON.stringify({
        form: 'capsule',
        swatch: 5,
        eyes: 'visor',
        aura: 'orbit',
        accessory: 'crown',
      }),
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      activeThread: null,
      tabs: [],
      selectedId: null,
      isDraft: true,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
    };

    const { container, rerender } = render(
      createElement(MotionProvider, null, createElement(AgentChatSurface, draftProps))
    );

    const heroSvg = container.querySelector('.agent-chat-hero svg.agent-avatar');
    expect(heroSvg).toBeInTheDocument();
    expect(heroSvg).toHaveAttribute('data-variant', 'hero');
    expect(heroSvg).toHaveAttribute('data-mood', 'idle');
    expect(heroSvg?.querySelector('[data-ap-eyes="visor"]')).toBeInTheDocument();
    expect(heroSvg?.querySelector('[data-ap-accessory="crown"]')).toBeInTheDocument();

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, { ...draftProps, prompt: 'Drafting a plan' })
      )
    );
    expect(container.querySelector('.agent-chat-hero svg.agent-avatar')).toHaveAttribute(
      'data-mood',
      'curious'
    );
  });

  it('keeps composer and transcript mounted without crossfade flicker across draft send and materialization', () => {
    const draftEmpty = { ...createAgentThread('draft-a1', 'New Chat'), items: [] };
    const userItem = createAgentThread('draft-a1', 'New Chat').items[0];
    const draftStarted: ExtendedChatThread = {
      ...draftEmpty,
      status: 'running',
      items: [userItem],
    };
    const materializedStarted: ExtendedChatThread = {
      ...draftStarted,
      id: 'agent-real-1',
    };

    const baseProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      tabs: [],
      selectedId: draftEmpty.id,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
    };

    const { container, rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          activeThread: draftEmpty,
          isDraft: true,
        })
      )
    );

    const composerRegion = container.querySelector('[data-testid="thread-composer-region"]');
    expect(composerRegion).not.toBeNull();
    expect(composerRegion).toHaveClass('chat-thread-layout__composer');

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          activeThread: draftStarted,
          isDraft: false,
          running: true,
        })
      )
    );

    const firstTranscript = container.querySelector('.chat-transcript');
    expect(firstTranscript).not.toBeNull();
    expect(container.querySelector('[data-testid="thread-composer-region"]')).toBe(composerRegion);

    window.dispatchEvent(
      new CustomEvent('kite:thread-materialized', {
        detail: { draftId: 'draft-a1', realId: 'agent-real-1' },
      })
    );

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          activeThread: materializedStarted,
          tabs: [{ id: 'agent-real-1', title: 'New Chat', running: true }],
          selectedId: 'agent-real-1',
          isDraft: false,
          running: true,
        })
      )
    );

    const transcripts = Array.from(container.querySelectorAll('.chat-transcript'));
    expect(transcripts).toHaveLength(1);
    expect(transcripts[0]).toBe(firstTranscript);
    expect(container.querySelector('[data-testid="thread-composer-region"]')).toBe(composerRegion);
  });
});

describe('AgentChatSurface inline proactive briefing', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  afterEach(() => {
    cleanup();
    vi.mocked(ipc.invokeCommand).mockReset();
    vi.mocked(ipc.invokeCommand).mockResolvedValue(null);
    resetAppLocaleForTests();
  });

  const makeProps = (overrides: Record<string, unknown> = {}) => ({
    agentId: 'agent-1',
    agentName: 'Builder',
    engineLabel: 'Claude',
    workspaceId: 'ws-1',
    workspaceName: 'Workspace',
    workspaces: [{ id: 'ws-1', name: 'Workspace' }],
    activeThread: null,
    tabs: [],
    selectedId: null,
    isDraft: true,
    running: false,
    prompt: '',
    attachments: [],
    totalTokens: 0,
    dynamicModels: [],
    onNew: vi.fn(),
    onSelect: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onChangePrompt: vi.fn(),
    onSend: vi.fn(),
    onSendInitial: vi.fn(),
    onStop: vi.fn(),
    onPickAttachments: vi.fn(),
    onStageFiles: vi.fn(),
    onStagePaths: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onUpdateConfig: vi.fn(),
    ...overrides,
  });

  it('renders nothing when there are 0 pending Needs You items and 0 suggestions', async () => {
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: 'agent-1', items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return { agentId: 'agent-1', suggestions: [], dismissedTitles: [], pendingCount: 0 };
      }
      return null;
    });

    render(createElement(MotionProvider, null, createElement(AgentChatSurface, makeProps())));

    await waitFor(() => {
      expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith(
        'list_agent_suggestions',
        expect.objectContaining({ agentId: 'agent-1' }),
      );
    });
    expect(screen.queryByTestId('agent-proactive-briefing')).not.toBeInTheDocument();
  });

  it('prioritizes Needs You over newest Suggestions (max 3 inline), collapses when inspectorVisible && !isDraft, and handles actions', async () => {
    const onSendInitial = vi.fn();
    let currentSuggestions = [
      {
        id: 'sug-old',
        agentId: 'agent-1',
        title: 'Older proposal',
        why: 'Visible when inline briefing holds up to 3 cards',
        ask: 'Run older proposal',
        status: 'pending',
        createdAtUnixMs: 1000,
      },
      {
        id: 'sug-new',
        agentId: 'agent-1',
        title: 'Finish open ODD task',
        why: 'Closes remaining verification gap',
        ask: 'Finish the open ODD task now',
        status: 'pending',
        createdAtUnixMs: 3000,
      },
    ];

    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-1',
              agentId: 'agent-1',
              title: 'Choose target branch',
              question: 'Merge to main or feat?',
              status: 'needs_you',
              options: [
                { id: 'opt-main', label: 'Use main', recommended: true },
                { id: 'opt-feat', label: 'Keep feat' },
              ],
              version: 4,
              createdAtUnixMs: 2000,
              updatedAtUnixMs: 2000,
            },
          ],
        };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: currentSuggestions,
          dismissedTitles: [],
          pendingCount: currentSuggestions.length,
        };
      }
      if (cmd === 'answer_agent_work_item') {
        return { item: { id: 'item-1', status: 'working', version: 5 } };
      }
      if (cmd === 'accept_agent_suggestion') {
        return { accepted: true, suggestion: { id: 'sug-new', status: 'accepted' } };
      }
      if (cmd === 'dismiss_agent_suggestion') {
        currentSuggestions = currentSuggestions.filter((s) => s.id !== 'sug-old');
        return { dismissed: true, dismissedTitles: ['Older proposal'] };
      }
      return null;
    });

    const t1 = createAgentThread('agent-t1', 'Active Thread');
    const { rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeProps({
            activeThread: t1,
            tabs: [{ id: t1.id, title: t1.title }],
            selectedId: t1.id,
            isDraft: false,
            inspectorVisible: true,
            onSendInitial,
          }),
        ),
      ),
    );

    // Hidden completely when Inbox (inspectorVisible) is open to eliminate duplicate surface noise
    await waitFor(() => {
      expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith('list_agent_suggestions', expect.anything());
    });
    expect(screen.queryByTestId('agent-proactive-briefing')).not.toBeInTheDocument();

    // Collapsed by default when inspector is closed on an active non-draft thread
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeProps({
            activeThread: t1,
            tabs: [{ id: t1.id, title: t1.title }],
            selectedId: t1.id,
            isDraft: false,
            inspectorVisible: false,
            onSendInitial,
          }),
        ),
      ),
    );
    const toggle = await screen.findByTestId('agent-proactive-briefing-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('1 needs you · 2 proposals');

    // Expanded by default in draft state when inspector is closed
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeProps({
            isDraft: true,
            inspectorVisible: false,
            onSendInitial,
          }),
        ),
      ),
    );

    expect(await screen.findByTestId('briefing-needs-you-item-1')).toBeInTheDocument();
    expect(screen.getByTestId('briefing-suggestion-sug-new')).toBeInTheDocument();
    expect(screen.getByTestId('briefing-suggestion-sug-old')).toBeInTheDocument();

    // Quick reply on Needs You passes expectedVersion
    fireEvent.click(screen.getByRole('button', { name: 'Use main' }));
    await waitFor(() => {
      expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith(
        'answer_agent_work_item',
        expect.objectContaining({
          agentId: 'agent-1',
          itemId: 'item-1',
          expectedVersion: 4,
          optionId: 'opt-main',
        }),
      );
    });

    // Start in chat accepts suggestion and submits ask
    const suggestionCard = screen.getByTestId('briefing-suggestion-sug-new');
    fireEvent.click(within(suggestionCard).getByRole('button', { name: 'Start in chat' }));
    await waitFor(() => {
      expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith(
        'accept_agent_suggestion',
        expect.objectContaining({ agentId: 'agent-1', suggestionId: 'sug-new' }),
      );
      expect(onSendInitial).toHaveBeenCalledWith('Finish the open ODD task now');
    });
  });

  it('renders up to 3 proposals inline in draft and overflows 4+ proposals to the inspector panel', async () => {
    const ipc = await import('../../../lib/ipc');
    const makeSuggestion = (idx: number) => ({
      id: `sug-${idx}`,
      agentId: 'agent-1',
      title: `Proposal ${idx}`,
      why: `Reason ${idx}`,
      ask: `Run proposal ${idx}`,
      status: 'pending' as const,
      createdAtUnixMs: idx * 1000,
    });

    let suggestions = [makeSuggestion(1), makeSuggestion(2), makeSuggestion(3)];
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: 'agent-1', items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions,
          dismissedTitles: [],
          pendingCount: suggestions.length,
        };
      }
      return null;
    });

    const { rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, makeProps({ isDraft: true })),
      ),
    );

    const toggle3 = await screen.findByTestId('agent-proactive-briefing-toggle');
    expect(toggle3).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByTestId('briefing-suggestion-sug-3')).toBeInTheDocument();
    expect(screen.getByTestId('briefing-suggestion-sug-2')).toBeInTheDocument();
    expect(screen.getByTestId('briefing-suggestion-sug-1')).toBeInTheDocument();

    // 4 proposals exceed MAX_INLINE_BRIEFING_CARDS = 3 and overflow to the inspector panel
    suggestions = [makeSuggestion(1), makeSuggestion(2), makeSuggestion(3), makeSuggestion(4)];
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId: 'agent-1' } }),
      );
    });
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, makeProps({ isDraft: true })),
      ),
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-proactive-briefing-toggle')).toHaveTextContent('4 proposals');
    });
    const toggle4 = screen.getByTestId('agent-proactive-briefing-toggle');
    expect(toggle4).not.toHaveAttribute('aria-expanded');
    expect(screen.queryByTestId('briefing-suggestion-sug-4')).not.toBeInTheDocument();

    const inspectorListener = vi.fn();
    window.addEventListener('kite:open-agent-inspector', inspectorListener);
    try {
      fireEvent.click(toggle4);
      expect(inspectorListener).toHaveBeenCalledTimes(1);
      const event = inspectorListener.mock.calls[0][0] as CustomEvent<{
        tab?: string;
        suggestion?: unknown;
      }>;
      expect(event.detail).toEqual({ tab: 'suggestions', suggestion: undefined });
    } finally {
      window.removeEventListener('kite:open-agent-inspector', inspectorListener);
    }
  });

  it('includes current-turn subagent changes in AgentChatSurface ChangedFilesCard', () => {
    const t1 = createAgentThread('agent-sub-changes', 'Agent With Subagents');
    t1.items = [
      {
        id: 'u1',
        kind: 'user',
        text: 'Delegate work',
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
        title: 'Backend Worker',
        text: '',
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 110,
        attachments: [],
        subagentMeta: {
          subagentId: 'sub-agent-1',
          childThreadId: 'child-agent-1',
          action: 'spawn',
          role: 'Backend Worker',
          status: 'completed',
          stepCount: 1,
        },
      },
    ];
    t1.subagentRuns = [
      {
        subagentId: 'sub-agent-1',
        parentThreadId: t1.id,
        parentToolCallId: 'sub-call-1',
        childThreadId: 'child-agent-1',
        role: 'Backend Worker',
        status: 'completed',
        stepCount: 1,
        items: [],
        changedFilesSummary: {
          filesCount: 2,
          addedLines: 14,
          removedLines: 3,
          paths: ['src/workerA.ts', 'src/workerB.ts'],
          files: [
            { path: 'src/workerA.ts', additions: 10, deletions: 2 },
            { path: 'src/workerB.ts', additions: 4, deletions: 1 },
          ],
        },
        startedAtUnixMs: 110,
        updatedAtUnixMs: 130,
      },
    ];

    const { container } = render(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeProps({
            activeThread: t1,
            tabs: [{ id: t1.id, title: t1.title }],
            selectedId: t1.id,
            isDraft: false,
          }),
        ),
      ),
    );

    const hud = screen.getByTestId('thread-hud');
    const card = screen.getByRole('region', { name: '2 changed files' });
    expect(hud.contains(card)).toBe(true);
    expect(container.querySelector('.kite-composer-shell')?.contains(card)).toBe(false);
    expect(within(card).getByText('+14')).toBeInTheDocument();
    expect(within(card).getByText('-3')).toBeInTheDocument();
  });

  it('keeps briefing collapsed on active threads even with sensitive approvals and mounts agent live approval inline with docked toggle', async () => {
    window.localStorage.removeItem('kite:approval-placement');
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-sens-1',
              agentId: 'agent-1',
              title: 'Edit Swarm coordinator',
              status: 'needs_you',
              gateKind: 'live_tool_approval',
              sensitiveModules: ['Swarm'],
              question: 'Approve Swarm edit?',
              options: [{ id: 'allow_once', label: 'Approve once', recommended: true }],
              version: 2,
              createdAtUnixMs: 2000,
              updatedAtUnixMs: 2000,
            },
          ],
        };
      }
      if (cmd === 'list_agent_suggestions') {
        return { agentId: 'agent-1', suggestions: [], dismissedTitles: [], pendingCount: 0 };
      }
      return null;
    });

    const openInspectorSpy = vi.fn();
    const onOpenInspector = (ev: Event) => openInspectorSpy((ev as CustomEvent).detail);
    window.addEventListener('kite:open-agent-inspector', onOpenInspector);

    const t1 = createAgentThread('agent-apr-1', 'Active Agent Chat');
    t1.items = [
      {
        id: 'u1',
        kind: 'user',
        text: 'Inspect repository state',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 100,
        attachments: [],
      },
    ];
    t1.pendingApproval = {
      id: 'apr-agent-1',
      toolName: 'shell',
      title: 'Run tests',
      detail: 'npx vitest run',
      risk: 'command',
      impact: 'Executes test runner',
    };

    const { container } = render(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeProps({
            activeThread: t1,
            tabs: [{ id: t1.id, title: t1.title }],
            selectedId: t1.id,
            isDraft: false,
            inspectorVisible: false,
            onApprovalDecision: vi.fn(),
          }),
        ),
      ),
    );

    const toggle = await screen.findByTestId('agent-proactive-briefing-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('briefing-needs-you-item-sens-1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-proactive-review-in-panel'));
    expect(openInspectorSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tab: 'items',
        filter: 'needs_you',
      }),
    );

    // Inline approval lives inside the scrollable transcript without header Inline/Dock clutter
    const inlineSlot = screen.getByTestId('agent-inline-approval-slot');
    expect(inlineSlot.contains(screen.getByTestId('chat-approval-card'))).toBe(true);
    expect(screen.queryByTestId('chat-approval-placement-toggle')).not.toBeInTheDocument();

    // Switch to docked placement above composer via approvalPlacement store
    act(() => {
      setApprovalPlacement('docked');
    });
    expect(screen.queryByTestId('agent-inline-approval-slot')).not.toBeInTheDocument();
    expect(
      container.querySelector('.kite-composer-shell')?.contains(screen.getByTestId('chat-approval-card')),
    ).toBe(true);

    window.removeEventListener('kite:open-agent-inspector', onOpenInspector);
    window.localStorage.removeItem('kite:approval-placement');
  });
});

describe('AgentChatSurface Voice Mode Parity & Bidirectional Sync (S1, S3, T8)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  afterEach(() => {
    cleanup();
    voiceSessionStore.stopSession();
    voiceSessionStore.setInactivityNotice(null);
    voiceSessionStore.clearThreadVoiceTurns('agent-voice-1');
    voiceSessionStore.clearThreadVoiceTurns('agent-voice-sync-1');
    vi.mocked(ipcCore.isTauriEnvironment).mockReturnValue(false);
    vi.mocked(ipc.invokeCommand).mockReset();
    vi.mocked(ipc.invokeCommand).mockResolvedValue(null);
    localStorage.removeItem(VOICE_CALL_RECEIPTS_STORAGE_KEY);
    resetAppLocaleForTests();
  });

  const makeVoiceProps = (overrides: Record<string, unknown> = {}) => ({
    agentId: 'agent-1',
    agentName: 'Builder',
    engineLabel: 'Claude',
    workspaceId: 'ws-1',
    workspaceName: 'Workspace',
    workspaces: [{ id: 'ws-1', name: 'Workspace' }],
    activeThread: null,
    tabs: [],
    selectedId: null,
    isDraft: true,
    running: false,
    prompt: '',
    attachments: [],
    totalTokens: 0,
    dynamicModels: [],
    onNew: vi.fn().mockResolvedValue('agent-voice-1'),
    onSelect: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onChangePrompt: vi.fn(),
    onSend: vi.fn(),
    onSendInitial: vi.fn(),
    onStop: vi.fn(),
    onPickAttachments: vi.fn(),
    onStageFiles: vi.fn(),
    onStagePaths: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onUpdateConfig: vi.fn(),
    ...overrides,
  });

  it('binds agentId/agentName on startSession, renders VoiceTeleprompterDock, hides VoiceTranscriptCard while active, flushes interim tail on stop, and renders inactivityNotice + VoiceTranscriptCard', async () => {
    const activeThread = createAgentThread('agent-voice-1', 'Agent Voice Session');
    activeThread.items = [];

    await saveVoiceCallReceipt({
      callId: 'call-agent-prev',
      startedAt: 1000,
      endedAt: 5000,
      durationMs: 4000,
      turnCount: 1,
      toolsExecuted: [],
      boundThreadId: 'agent-voice-1',
      transport: 'cascaded',
      summaryLead: 'Resumen previo del agente.',
      summaryPoints: ['Se revisó el estado.', 'Todo limpio.'],
    });

    const { rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeVoiceProps({
            activeThread,
            tabs: [{ id: activeThread.id, title: activeThread.title }],
            selectedId: activeThread.id,
            isDraft: false,
          }),
        ),
      ),
    );

    // Prior receipt card renders while voice session is inactive
    expect(await screen.findByTestId('voice-transcript-card')).toBeInTheDocument();

    // Start Voice Mode -> binds agent identity on voiceSessionStore & shows VoiceTeleprompterDock
    const startBtn = screen.getByLabelText('Start voice session');
    await act(async () => {
      fireEvent.click(startBtn);
      await Promise.resolve();
    });

    expect(voiceSessionStore.getSnapshot()).toMatchObject({
      phase: 'active',
      boundThreadId: 'agent-voice-1',
      boundAgentId: 'agent-1',
      boundAgentName: 'Builder',
      activeSurface: 'thread',
    });

    // Hydrate a live teleprompter voice line so VoiceTeleprompterDock reveals content while active
    act(() => {
      voiceSessionStore.appendLiveTeleprompterVoice('Analizando el estado del proyecto.', {
        spokenChars: 10,
      });
    });

    expect(screen.getByTestId('voice-teleprompter-dock')).toBeInTheDocument();
    expect(screen.getByTestId('live-agent-turn')).toBeInTheDocument();
    expect(screen.queryByTestId('voice-transcript-card')).not.toBeInTheDocument();

    // Also verify draft voice hero renders when in draft state with active voice
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeVoiceProps({
            activeThread,
            tabs: [{ id: activeThread.id, title: activeThread.title }],
            selectedId: activeThread.id,
            isDraft: true,
          }),
        ),
      ),
    );
    expect(screen.getByTestId('thread-voice-hero')).toBeInTheDocument();
    expect(screen.getByTestId('thread-voice-eyebrow')).toHaveTextContent('VOICE SESSION · BUILDER');
    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByTestId('thread-voice-eyebrow')).toHaveTextContent('SESIÓN DE VOZ · BUILDER');
    act(() => {
      setAppLocale('en');
    });

    // Record a completed voice turn and stop session -> onSessionEnded sets ended boundary & refreshes receipt
    act(() => {
      voiceSessionStore.addThreadVoiceTurn('agent-voice-1', {
        turnId: 'vt-ended-1',
        userPrompt: 'Revisa los últimos cambios',
        reply: 'Todo limpio en el workspace.',
        source: 'voz',
        createdAt: 2000,
        completedAt: 2500,
      });
      voiceSessionStore.setInactivityNotice('Sesión pausada por inactividad.');
      voiceSessionStore.stopSession();
    });

    // Verify flushPendingVoiceTranscriptTail helper preserves trailing partial speech cleanly
    const flushedTail = flushPendingVoiceTranscriptTail(
      'Revisa los últimos cambios pendientes',
      'agent-voice-1',
      voiceSessionStore.getThreadVoiceTurns('agent-voice-1'),
      3000
    );
    expect(flushedTail).toMatchObject({
      userPrompt: 'Revisa los últimos cambios pendientes',
      strategy: 'tail_flush',
      interrupted: true,
    });

    // Inactivity notice appears once voice session is inactive and dismisses cleanly
    const notice = await screen.findByTestId('voice-inactivity-notice');
    expect(notice).toHaveTextContent('Sesión pausada por inactividad.');
    fireEvent.click(within(notice).getByRole('button', { name: 'Got it' }));
    expect(screen.queryByTestId('voice-inactivity-notice')).not.toBeInTheDocument();
    expect(await screen.findByTestId('voice-transcript-card')).toBeInTheDocument();
  });

  it('hydrates thread history bidirectionally, invokes sync_voice_turn_to_thread only for unsynced turns, and deduplicates timeline by voiceTurnId', async () => {
    vi.mocked(ipcCore.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeCommand).mockResolvedValue({
      ok: true,
      threadId: 'agent-voice-sync-1',
      voiceTurnId: 'vt-new-2',
      updated: true,
    });

    const thread = createAgentThread('agent-voice-sync-1', 'Synced Agent Thread');
    thread.items = [
      {
        id: 'text-u1',
        kind: 'user',
        text: 'Primer mensaje de texto',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
        attachments: [],
      },
      {
        id: 'text-a1',
        kind: 'assistant',
        text: 'Respuesta de texto inicial',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1100,
        attachments: [],
      },
      {
        id: 'persisted-vt-1-user',
        kind: 'user',
        text: 'Turno ya sincronizado por voz',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2000,
        attachments: [],
        voiceTurnId: 'vt-sync-1',
      } as ExtendedChatThread['items'][number] & { voiceTurnId: string },
      {
        id: 'persisted-vt-1-assistant',
        kind: 'assistant',
        text: 'Respuesta ya sincronizada',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2200,
        attachments: [],
        voiceTurnId: 'vt-sync-1',
      } as ExtendedChatThread['items'][number] & { voiceTurnId: string },
    ];

    // Store both the already-persisted turn (vt-sync-1) and a newly completed voice turn (vt-new-2)
    voiceSessionStore.addThreadVoiceTurn('agent-voice-sync-1', {
      turnId: 'vt-sync-1',
      userPrompt: 'Turno ya sincronizado por voz',
      reply: 'Respuesta ya sincronizada',
      source: 'voz',
      createdAt: 2000,
      completedAt: 2200,
    });
    voiceSessionStore.addThreadVoiceTurn('agent-voice-sync-1', {
      turnId: 'vt-new-2',
      userPrompt: 'Nuevo turno por voz',
      reply: 'Nueva respuesta sincronizable',
      source: 'voz',
      strategy: 'cascaded',
      receipts: [
        {
          actionIdx: 0,
          type: 'call_thinker_agent',
          ok: true,
          summaryEs: 'Tarea delegada al Thinker',
        },
      ],
      createdAt: 3000,
      completedAt: 3400,
    });

    // Verify mergeTimeline deduplication directly by voiceTurnId
    const projected = voiceTurnsToChatItems(
      voiceSessionStore.getThreadVoiceTurns('agent-voice-sync-1')
    );
    const merged = mergeTimeline(thread.items, projected);
    expect(merged.filter((i) => i.text === 'Turno ya sincronizado por voz')).toHaveLength(1);
    expect(merged.filter((i) => i.text === 'Respuesta ya sincronizada')).toHaveLength(1);
    expect(merged.filter((i) => i.text === 'Nuevo turno por voz')).toHaveLength(1);

    render(
      createElement(
        MotionProvider,
        null,
        createElement(
          AgentChatSurface,
          makeVoiceProps({
            activeThread: thread,
            tabs: [{ id: thread.id, title: thread.title }],
            selectedId: thread.id,
            isDraft: false,
          }),
        ),
      ),
    );

    // Seeded text history + voice turns are hydrated into voiceSessionStore
    const history = voiceSessionStore.getConversationHistory('agent-voice-sync-1', 8);
    expect(history.some((m) => m.role === 'user' && m.content === 'Primer mensaje de texto')).toBe(
      true
    );
    expect(history.some((m) => m.role === 'assistant' && m.content === 'Nueva respuesta sincronizable')).toBe(
      true
    );

    // sync_voice_turn_to_thread runs for vt-new-2 and skips already-persisted vt-sync-1
    await waitFor(() => {
      expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith(
        'sync_voice_turn_to_thread',
        expect.objectContaining({
          threadId: 'agent-voice-sync-1',
          voiceTurnId: 'vt-new-2',
          userPrompt: 'Nuevo turno por voz',
          assistantReply: 'Nueva respuesta sincronizable',
        })
      );
    });
    const syncCalls = vi
      .mocked(ipc.invokeCommand)
      .mock.calls.filter(([cmd]) => cmd === 'sync_voice_turn_to_thread');
    expect(syncCalls).toHaveLength(1);

    // Rendered DOM shows persisted voiceTurnId messages once (no duplicates)
    expect(screen.getAllByText('Turno ya sincronizado por voz')).toHaveLength(1);
    expect(screen.getAllByText('Respuesta ya sincronizada')).toHaveLength(1);
    expect(screen.getAllByText('Nuevo turno por voz')).toHaveLength(1);
  });

  it('renders green unread dot on unselected unread manual chats and inside switcher popover (S2)', () => {
    const tSelected = createAgentThread('agent-tab-sel', 'Selected Chat');
    const tUnreadManual = createAgentThread('agent-tab-unread-manual', 'Direct Followup');
    const tUnreadRoutine = createAgentThread('agent-tab-unread', 'Routine: Roadmap Pulse');
    const tRunning = createAgentThread('agent-tab-run', 'Running Tab');

    render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Product Owner',
          engineLabel: 'Antigravity',
          workspaceId: 'ws-1',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          activeThread: tSelected,
          tabs: [
            { id: tSelected.id, title: tSelected.title, unread: true },
            { id: tUnreadManual.id, title: tUnreadManual.title, unread: true },
            { id: tUnreadRoutine.id, title: tUnreadRoutine.title, unread: true, routineId: 'r-1' },
            { id: tRunning.id, title: tRunning.title, unread: true, running: true, status: 'running' },
          ],
          selectedId: tSelected.id,
          isDraft: false,
          running: false,
          prompt: '',
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          dynamicAgents: [],
          ensureDynamicAgents: vi.fn(),
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onChangePrompt: vi.fn(),
          onSend: vi.fn(),
          onSendInitial: vi.fn(),
          onSetAttachments: vi.fn(),
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onRefreshModels: vi.fn(),
          onUpdateConfig: vi.fn(),
          onApprovalDecision: vi.fn(),
        }),
      ),
    );

    expect(screen.getByTestId('agent-switcher-has-unread')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-chat-switcher-trigger'));
    const popover = screen.getByTestId('agent-chat-switcher-popover');

    expect(within(popover).queryByTestId(`agent-tab-unread-dot-${tSelected.id}`)).toBeNull();
    expect(within(popover).getByTestId(`agent-tab-unread-dot-${tUnreadManual.id}`)).toBeInTheDocument();
    expect(within(popover).queryByTestId(`agent-tab-unread-dot-${tRunning.id}`)).toBeNull();

    // Routine run stays collapsed until disclosed
    const routinesToggle = within(popover).getByTestId('agent-chat-switcher-routines-toggle');
    expect(routinesToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(popover).queryByTestId(`agent-tab-unread-dot-${tUnreadRoutine.id}`)).toBeNull();

    fireEvent.click(routinesToggle);
    expect(routinesToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(popover).getByTestId(`agent-tab-unread-dot-${tUnreadRoutine.id}`)).toBeInTheDocument();
  });

  it('switches switcher statuses, overflow actions, routine notice, and draft hero live between en and es', () => {
    const tUnread = {
      ...createAgentThread('agent-tab-unread-i18n', 'Routine Pulse'),
      items: [],
      routineId: 'routine-1',
    };

    render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...makeVoiceProps({
            activeThread: tUnread,
            tabs: [{ id: tUnread.id, title: tUnread.title, unread: true, routineId: 'routine-1' }],
            selectedId: 'other-tab',
            isDraft: true,
          }),
        }),
      ),
    );

    expect(screen.getByText('What should we build?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This chat was created by a routine. Review it here; start a new chat to reply.'
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-chat-switcher-trigger'));
    fireEvent.click(screen.getByTestId('agent-chat-switcher-routines-toggle'));
    expect(screen.getByText('New reply')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-chat-more-btn'));
    expect(screen.getByRole('menuitem', { name: 'Open in Thread' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('¿Qué construimos hoy?')).toBeInTheDocument();
    expect(screen.getByText('Nueva respuesta')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Este chat fue creado por una rutina. Revísalo aquí; inicia un nuevo chat para responder.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Abrir en Hilo' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('What should we build?')).toBeInTheDocument();
  });
});

describe('Option A AgentChatSwitcher & Unified Header (S2)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('separates manual chats from routine runs, supports search (>4), inline rename, archive, footer actions, and unified header chrome', () => {
    const onSelect = vi.fn();
    const onNew = vi.fn();
    const onRename = vi.fn();
    const onArchive = vi.fn();
    const onOpenArchived = vi.fn();
    const onToggleInspector = vi.fn();
    const onToggleEdit = vi.fn();
    const tActive = createAgentThread('manual-1', 'Architecture Sync');

    const baseProps = {
      agentId: 'agent-1',
      agentName: 'Architect',
      engineLabel: 'Antigravity',
      workspaceId: 'ws-1',
      workspaceName: 'Workspace',
      workspaces: [{ id: 'ws-1', name: 'Workspace' }],
      activeThread: tActive,
      tabs: [
        { id: 'manual-1', title: 'Architecture Sync' },
        { id: 'manual-2', title: 'Security Audit', unread: true },
        { id: 'manual-3', title: 'Memory Schema' },
        { id: 'routine-1', title: 'Nightly Check', routineId: 'r-1' },
        { id: 'routine-2', title: 'Morning Digest', routineId: 'r-2' },
      ],
      selectedId: 'manual-1',
      isDraft: false,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew,
      onSelect,
      onRename,
      onArchive,
      onOpenArchived,
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
      unifiedHeader: {
        inspectorVisible: false,
        needsYouCount: 2,
        sensitiveApprovalCount: 0,
        sensitiveModules: [],
        pendingSuggestionsCount: 1,
        currentRunningCount: 0,
        onToggleInspector,
        onToggleEdit,
      },
    };

    const { rerender } = render(
      createElement(MotionProvider, null, createElement(AgentChatSurface, baseProps)),
    );

    // Unified single header renders identity + switcher + Inbox badge + Configure, and hides 0 working pill
    expect(screen.getByRole('heading', { name: 'Architect' })).toBeInTheDocument();
    expect(screen.queryByText(/0 working/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-inspector-approval-count')).toHaveTextContent('2');

    fireEvent.click(screen.getByRole('button', { name: 'Toggle agent inspector' }));
    expect(onToggleInspector).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit agent' }));
    expect(onToggleEdit).toHaveBeenCalledTimes(1);

    // Rerender with active running count > 0
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          unifiedHeader: {
            ...baseProps.unifiedHeader,
            currentRunningCount: 2,
          },
        }),
      ),
    );
    expect(screen.getByText('2 working')).toBeInTheDocument();

    // Open Switcher popover (>4 total tabs enables search)
    fireEvent.click(screen.getByTestId('agent-chat-switcher-trigger'));
    const popover = screen.getByTestId('agent-chat-switcher-popover');
    const searchInput = within(popover).getByPlaceholderText('Search conversations…');
    expect(within(popover).getByText('Security Audit')).toBeInTheDocument();
    expect(within(popover).queryByText('Nightly Check')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'Security' } });
    expect(within(popover).getByText('Security Audit')).toBeInTheDocument();
    expect(within(popover).queryByText('Memory Schema')).not.toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: '' } });

    // Inline rename
    fireEvent.click(within(popover).getByRole('button', { name: 'Rename Security Audit' }));
    const renameInput = within(popover).getByLabelText('Chat title') as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: 'Security Followup' } });
    fireEvent.submit(renameInput.closest('form')!);
    expect(onRename).toHaveBeenCalledWith('manual-2', 'Security Followup');

    // Archive and footer buttons
    fireEvent.click(within(popover).getByRole('button', { name: 'Archive Memory Schema' }));
    expect(onArchive).toHaveBeenCalledWith('manual-3');

    fireEvent.click(within(popover).getByTestId('agent-chat-switcher-new'));
    expect(onNew).toHaveBeenCalledTimes(1);

    // Reopen and expand Routine runs (2)
    fireEvent.click(screen.getByTestId('agent-chat-switcher-trigger'));
    const reopened = screen.getByTestId('agent-chat-switcher-popover');
    const routinesBtn = within(reopened).getByTestId('agent-chat-switcher-routines-toggle');
    expect(routinesBtn).toHaveTextContent('Routine runs (2)');
    fireEvent.click(routinesBtn);
    expect(within(reopened).getByText('Nightly Check')).toBeInTheDocument();

    fireEvent.click(within(reopened).getByTestId('agent-chat-switcher-archived'));
    expect(onOpenArchived).toHaveBeenCalledTimes(1);

    // Selecting a routine chat keeps Routine runs auto-expanded on next open
    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          ...baseProps,
          selectedId: 'routine-1',
        }),
      ),
    );
    fireEvent.click(screen.getByTestId('agent-chat-switcher-trigger'));
    expect(screen.getByTestId('agent-chat-switcher-routines-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(
      within(screen.getByTestId('agent-chat-switcher-popover')).getByText('Nightly Check'),
    ).toBeInTheDocument();
  });

  it('pins and unpins manual and routine conversations in AgentChatSwitcher with live en/es labels', () => {
    const onTogglePin = vi.fn();
    const tActive = createAgentThread('manual-1', 'Architecture Sync');

    render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Architect',
          engineLabel: 'Antigravity',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          activeThread: tActive,
          tabs: [
            { id: 'manual-1', title: 'Architecture Sync', pinned: true },
            { id: 'manual-2', title: 'Security Audit', pinned: false },
            { id: 'routine-1', title: 'Nightly Check', routineId: 'r-1', pinned: false },
          ],
          selectedId: 'manual-1',
          isDraft: false,
          running: false,
          prompt: '',
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onTogglePin,
          onChangePrompt: vi.fn(),
          onSend: vi.fn(),
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig: vi.fn(),
        }),
      ),
    );

    fireEvent.click(screen.getByTestId('agent-chat-switcher-trigger'));
    const popover = screen.getByTestId('agent-chat-switcher-popover');

    const unpinArchBtn = within(popover).getByRole('button', { name: 'Unpin Architecture Sync' });
    expect(unpinArchBtn).toHaveAttribute('aria-pressed', 'true');
    expect(unpinArchBtn).toHaveAttribute('data-pinned', 'true');
    fireEvent.click(unpinArchBtn);
    expect(onTogglePin).toHaveBeenCalledWith('manual-1', false);

    const pinAuditBtn = within(popover).getByRole('button', { name: 'Pin Security Audit' });
    expect(pinAuditBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pinAuditBtn);
    expect(onTogglePin).toHaveBeenCalledWith('manual-2', true);

    fireEvent.click(within(popover).getByTestId('agent-chat-switcher-routines-toggle'));
    const pinRoutineBtn = within(popover).getByRole('button', { name: 'Pin Nightly Check' });
    fireEvent.click(pinRoutineBtn);
    expect(onTogglePin).toHaveBeenCalledWith('routine-1', true);

    act(() => {
      setAppLocale('es');
    });
    expect(within(popover).getByRole('button', { name: 'Desfijar Architecture Sync' })).toBeInTheDocument();
    expect(within(popover).getByRole('button', { name: 'Fijar Security Audit' })).toBeInTheDocument();
  });

  it('renders canonical AgentStatusIndicator for running/waiting states, separates background running from unread dots, and formats real relative timestamps', () => {
    const tActive = createAgentThread('manual-idle', 'Current Idle Chat');
    const now = Date.now();
    render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Ship Guard',
          engineLabel: 'Antigravity',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          activeThread: tActive,
          tabs: [
            {
              id: 'manual-idle',
              title: 'Current Idle Chat',
              updatedAtUnixMs: now - 3 * 3_600_000,
            },
            {
              id: 'manual-running',
              title: 'Active Security Sweep',
              running: true,
              status: 'running',
              updatedAtUnixMs: now - 10_000,
            },
            {
              id: 'manual-unread',
              title: 'Finished Audit Report',
              unread: true,
              updatedAtUnixMs: now - 25 * 60_000,
            },
            {
              id: 'routine-wait',
              title: 'Routine: Push Gate',
              status: 'waiting',
              routineId: 'r-gate',
              updatedAtUnixMs: now - 120_000,
            },
          ],
          selectedId: 'manual-idle',
          isDraft: false,
          running: false,
          prompt: '',
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onOpenArchived: vi.fn(),
          onChangePrompt: vi.fn(),
          onSend: vi.fn(),
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig: vi.fn(),
        }),
      ),
    );

    const trigger = screen.getByTestId('agent-chat-switcher-trigger');
    expect(within(trigger).getByTestId('agent-switcher-has-running')).toBeInTheDocument();
    expect(within(trigger).getByTestId('agent-switcher-has-unread')).toBeInTheDocument();
    expect(within(within(trigger).getByTestId('agent-switcher-has-running')).getByTestId('agent-status-indicator')).toHaveAttribute(
      'data-status',
      'running',
    );

    fireEvent.click(trigger);
    const popover = screen.getByTestId('agent-chat-switcher-popover');

    const runningRowBtn = within(popover).getByText('Active Security Sweep').closest('button')!;
    expect(within(runningRowBtn).getByTestId('agent-status-indicator')).toHaveAttribute(
      'data-status',
      'running',
    );
    expect(within(runningRowBtn).queryByTestId('agent-tab-unread-dot-manual-running')).not.toBeInTheDocument();
    expect(within(runningRowBtn).getByText('Working')).toBeInTheDocument();

    const unreadRowBtn = within(popover).getByText('Finished Audit Report').closest('button')!;
    expect(within(unreadRowBtn).queryByTestId('agent-status-indicator')).not.toBeInTheDocument();
    expect(within(unreadRowBtn).getByTestId('agent-tab-unread-dot-manual-unread')).toBeInTheDocument();
    expect(within(unreadRowBtn).getByText('New reply')).toBeInTheDocument();

    const idleRowBtn = within(popover).getByText('Current Idle Chat').closest('button')!;
    expect(within(idleRowBtn).getByText('3h ago')).toBeInTheDocument();

    fireEvent.click(within(popover).getByTestId('agent-chat-switcher-routines-toggle'));
    const waitingRowBtn = within(popover).getByText('Routine: Push Gate').closest('button')!;
    expect(within(waitingRowBtn).getByTestId('agent-status-indicator')).toHaveAttribute(
      'data-status',
      'waiting',
    );
    expect(within(waitingRowBtn).getByText('Needs you')).toBeInTheDocument();
  });

  it('uses draftWorkspaceId when no activeThread exists and emits workspace updates on switch', () => {
    const onUpdateConfig = vi.fn();
    render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'agent-1',
          agentName: 'Builder',
          engineLabel: 'Claude',
          workspaceId: 'ws-crm',
          draftWorkspaceId: 'ws-kite',
          workspaces: [
            { id: 'ws-crm', name: 'crm-conecta' },
            { id: 'ws-kite', name: 'kite' },
          ],
          tabs: [],
          selectedId: null,
          activeThread: null,
          isDraft: true,
          running: false,
          prompt: '',
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onOpenArchived: vi.fn(),
          onChangePrompt: vi.fn(),
          onSend: vi.fn(),
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig,
        }),
      ),
    );

    const wsBtn = screen.getByRole('button', { name: 'kite' });
    expect(wsBtn).toBeInTheDocument();

    fireEvent.click(wsBtn);
    fireEvent.click(screen.getByRole('button', { name: 'crm-conecta' }));
    expect(onUpdateConfig).toHaveBeenCalledWith({ workspaceId: 'ws-crm' });
  });

  it('keeps incoming agent transcript and user bubble at opacity 1 on frame 0 of draft-to-conversation transition', () => {
    const prevMotion = document.documentElement.dataset.motion;
    document.documentElement.dataset.motion = 'full';
    try {
      const baseProps = {
        agentId: 'agent-1',
        agentName: 'Builder',
        engineLabel: 'Claude',
        workspaceId: 'ws-1',
        workspaceName: 'Workspace',
        workspaces: [{ id: 'ws-1', name: 'Workspace' }],
        tabs: [],
        selectedId: null,
        running: false,
        prompt: 'Keep agent prompt visible',
        attachments: [],
        totalTokens: 0,
        dynamicModels: [],
        onNew: vi.fn(),
        onSelect: vi.fn(),
        onRename: vi.fn(),
        onArchive: vi.fn(),
        onChangePrompt: vi.fn(),
        onSend: vi.fn(),
        onStop: vi.fn(),
        onPickAttachments: vi.fn(),
        onStageFiles: vi.fn(),
        onStagePaths: vi.fn(),
        onRemoveAttachment: vi.fn(),
        onUpdateConfig: vi.fn(),
      };

      const { container, rerender } = render(
        createElement(
          MotionProvider,
          null,
          createElement(AgentChatSurface, {
            ...baseProps,
            activeThread: null,
            isDraft: true,
          })
        )
      );

      const optimisticDraft: ExtendedChatThread = {
        ...createAgentThread('draft-agent-1', 'New Agent Chat'),
        status: 'running',
        items: [
          {
            id: 'u-agent-instant-1',
            kind: 'user',
            text: 'Keep agent prompt visible',
            title: null,
            detail: null,
            status: 'completed',
            streaming: false,
            exitCode: null,
            createdAtUnixMs: 1,
            attachments: [],
          },
        ],
      };

      rerender(
        createElement(
          MotionProvider,
          null,
          createElement(AgentChatSurface, {
            ...baseProps,
            activeThread: optimisticDraft,
            selectedId: optimisticDraft.id,
            isDraft: false,
            running: true,
            prompt: '',
          })
        )
      );

      const transcript = container.querySelector('.chat-transcript') as HTMLElement | null;
      const userBubble = container.querySelector('[data-turn-user-id="u-agent-instant-1"]') as HTMLElement | null;
      const exitingHero = container.querySelector('.chat-draft-hero') as HTMLElement | null;

      expect(transcript).not.toBeNull();
      expect(userBubble).not.toBeNull();
      expect(transcript?.style.opacity).not.toBe('0');
      expect(userBubble?.style.opacity).not.toBe('0');
      if (exitingHero) {
        expect(exitingHero.style.pointerEvents).toBe('none');
      }
    } finally {
      if (prevMotion === undefined) delete document.documentElement.dataset.motion;
      else document.documentElement.dataset.motion = prevMotion;
    }
  });

  it('rewinds the agent transcript when using Edit from here so repeated edits never stack duplicate user bubbles', async () => {
    const initialThread: ExtendedChatThread = {
      ...createAgentThread('argos-t1', 'Optimizacion Arquitectura VPS'),
      items: [
        {
          id: 'u-early',
          kind: 'user',
          text: 'Earlier turn that must remain',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 900,
          attachments: [],
        },
        {
          id: 'a-early',
          kind: 'assistant',
          text: 'Earlier reply that must remain',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 950,
          attachments: [],
        },
        {
          id: 'u-v1',
          kind: 'user',
          text: 'First draft message',
          title: null,
          detail: null,
          status: null,
          streaming: false,
          exitCode: null,
          createdAtUnixMs: 1000,
          attachments: [],
        },
      ],
    };

    const rewindCalls: string[] = [];

    function Harness() {
      const [thread, setThread] = useState<ExtendedChatThread>(initialThread);
      const [prompt, setPrompt] = useState('');
      return createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, {
          agentId: 'argos',
          agentName: 'Argos',
          engineLabel: 'Antigravity',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace',
          workspaces: [{ id: 'ws-1', name: 'Workspace' }],
          tabs: [{ id: thread.id, title: thread.title }],
          selectedId: thread.id,
          activeThread: thread,
          isDraft: false,
          running: false,
          prompt,
          attachments: [],
          totalTokens: 0,
          dynamicModels: [],
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onRename: vi.fn(),
          onArchive: vi.fn(),
          onChangePrompt: setPrompt,
          onSend: () => {
            setThread((prev) => ({
              ...prev,
              items: [
                ...prev.items,
                {
                  id: `u-v${rewindCalls.length + 1}`,
                  kind: 'user',
                  text: prompt,
                  title: null,
                  detail: null,
                  status: null,
                  streaming: false,
                  exitCode: null,
                  createdAtUnixMs: Date.now(),
                  attachments: [],
                },
              ],
            }));
            setPrompt('');
          },
          onStop: vi.fn(),
          onPickAttachments: vi.fn(),
          onStageFiles: vi.fn(),
          onStagePaths: vi.fn(),
          onRemoveAttachment: vi.fn(),
          onUpdateConfig: vi.fn(),
          onRewindThread: async (messageId: string) => {
            rewindCalls.push(messageId);
            setThread((prev) => {
              const idx = prev.items.findIndex(
                (item) => item.id === messageId && item.kind === 'user'
              );
              return idx < 0 ? prev : { ...prev, items: prev.items.slice(0, idx) };
            });
          },
        })
      );
    }

    const { container } = render(createElement(Harness));
    expect(screen.getByText('First draft message')).toBeInTheDocument();

    // First edit: Edit from here on u-v1 -> Rewind and keep file changes
    const v1Bubble = container.querySelector('[data-turn-user-id="u-v1"]') as HTMLElement;
    expect(v1Bubble).not.toBeNull();
    fireEvent.click(within(v1Bubble).getByTitle('Edit from here'));
    fireEvent.click(screen.getByRole('button', { name: 'Rewind and keep file changes' }));

    await waitFor(() => {
      expect(rewindCalls).toEqual(['u-v1']);
      expect(container.querySelector('[data-turn-user-id="u-v1"]')).toBeNull();
    });
    expect(screen.getByText('Earlier turn that must remain')).toBeInTheDocument();

    // Send v2
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('First draft message');
    fireEvent.change(textarea, { target: { value: 'Second edited message' } });
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(container.querySelector('[data-turn-user-id="u-v2"]')).not.toBeNull();
      expect(screen.getByText('Second edited message')).toBeInTheDocument();
    });
    expect(container.querySelector('[data-turn-user-id="u-v1"]')).toBeNull();

    // Second edit: Edit from here on u-v2 -> Rewind again -> send v3
    const v2Bubble = container.querySelector('[data-turn-user-id="u-v2"]') as HTMLElement;
    expect(v2Bubble).not.toBeNull();
    fireEvent.click(within(v2Bubble).getByTitle('Edit from here'));
    fireEvent.click(screen.getByRole('button', { name: 'Rewind and keep file changes' }));

    await waitFor(() => {
      expect(rewindCalls).toEqual(['u-v1', 'u-v2']);
      expect(container.querySelector('[data-turn-user-id="u-v2"]')).toBeNull();
    });

    fireEvent.change(textarea, { target: { value: 'Third final message' } });
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(container.querySelector('[data-turn-user-id="u-v3"]')).not.toBeNull();
      expect(screen.getByText('Third final message')).toBeInTheDocument();
    });
    expect(container.querySelector('[data-turn-user-id="u-v1"]')).toBeNull();
    expect(container.querySelector('[data-turn-user-id="u-v2"]')).toBeNull();
    expect(container.querySelectorAll('[data-turn-user-id]')).toHaveLength(2);
  });

  it('folds agent reads, edits, and commands into one ChatWorkGroup with a single burst-anchored living task row that preserves open state across updates', async () => {
    const diffPreviewNav = await import('../../../lib/diffPreviewNav');
    const openDiffSpy = vi.spyOn(diffPreviewNav, 'openDiffsInRightDock').mockImplementation(() => {});

    const base = {
      title: null,
      detail: null,
      status: 'completed' as const,
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 2000,
      attachments: [],
    };
    const patch = [
      'diff --git a/src/demo.ts b/src/demo.ts',
      '--- a/src/demo.ts',
      '+++ b/src/demo.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');

    const threadV1: ExtendedChatThread = {
      ...createAgentThread('agent-tasks-1', 'Unified Execution'),
      items: [
        { ...base, id: 'u1', kind: 'user', status: null, text: 'Ship unified tasks' },
        { ...base, id: 'r1', kind: 'tool', toolKind: 'read', title: 'Read a.ts', filePath: 'src/a.ts', text: '' },
        {
          ...base,
          id: 'tl1',
          kind: 'tool',
          toolKind: 'taskList',
          toolName: 'update_steps',
          text: '',
          taskList: {
            tasks: [
              { content: 'Audit code', status: 'in_progress', activeForm: 'Auditing code' },
              { content: 'Verify build', status: 'pending' },
            ],
          },
        },
        {
          ...base,
          id: 'e1',
          kind: 'tool',
          toolKind: 'fileChange',
          title: 'Edit src/demo.ts',
          filePath: 'src/demo.ts',
          addedLines: 1,
          removedLines: 1,
          text: patch,
        },
        {
          ...base,
          id: 'tl2',
          kind: 'tool',
          toolKind: 'taskList',
          toolName: 'update_steps',
          text: '',
          taskList: {
            tasks: [
              { content: 'Audit code', status: 'completed' },
              { content: 'Verify build', status: 'in_progress', activeForm: 'Verifying build' },
            ],
          },
        },
        {
          ...base,
          id: 'c1',
          kind: 'command',
          command: 'npx vitest run',
          title: 'npx vitest run',
          text: '1 passed',
          durationSeconds: 1.5,
        },
      ],
    };

    const threadV2: ExtendedChatThread = {
      ...threadV1,
      items: [
        ...threadV1.items,
        {
          ...base,
          id: 'tl3',
          kind: 'tool',
          toolKind: 'taskList',
          toolName: 'update_steps',
          text: '',
          taskList: {
            tasks: [
              { content: 'Audit code', status: 'completed' },
              { content: 'Verify build', status: 'completed' },
            ],
          },
        },
        { ...base, id: 'a1', kind: 'assistant', text: 'Done!' },
      ],
    };

    const baseProps = {
      agentId: 'agent-1',
      agentName: 'Builder',
      engineLabel: 'Claude',
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      workspaces: [{ id: 'ws-1', name: 'kite', path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite' } as any],
      tabs: [{ id: threadV1.id, title: threadV1.title }],
      selectedId: threadV1.id,
      isDraft: false,
      running: false,
      prompt: '',
      attachments: [],
      totalTokens: 0,
      dynamicModels: [],
      onNew: vi.fn(),
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onChangePrompt: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onPickAttachments: vi.fn(),
      onStageFiles: vi.fn(),
      onStagePaths: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onUpdateConfig: vi.fn(),
    };

    const { container, rerender } = render(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, { ...baseProps, activeThread: threadV1 }),
      ),
    );

    const groups = container.querySelectorAll('.chat-work-group');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.querySelector('.chat-work-group__toggle')).toHaveTextContent(
      'Read 1 file, Changed 1 file, Ran 1 command',
    );
    expect(container.querySelector('.chat-work-entry[data-standalone="true"]')).toBeNull();

    // Only one surviving living task row (tl1 superseded by tl2)
    const taskRows = container.querySelectorAll('[data-testid="chat-task-timeline-row"]');
    expect(taskRows).toHaveLength(1);
    expect(screen.getByTestId('chat-task-row-count').textContent).toBe('1/2');
    expect(screen.queryByTestId('chat-task-row-diffs')).toBeNull();

    // Expand task row inline, then receive tl3 in the same lifecycle -> drawer stays open!
    const taskTrigger = taskRows[0]!.querySelector('button.chat-task-row__trigger') as HTMLButtonElement;
    fireEvent.click(taskTrigger);
    expect(taskTrigger.getAttribute('aria-expanded')).toBe('true');

    rerender(
      createElement(
        MotionProvider,
        null,
        createElement(AgentChatSurface, { ...baseProps, activeThread: threadV2 }),
      ),
    );

    expect(container.querySelectorAll('[data-testid="chat-task-timeline-row"]')).toHaveLength(1);
    expect(screen.getByTestId('chat-task-row-count').textContent).toBe('2/2');
    expect(
      container
        .querySelector('[data-testid="chat-task-timeline-row"] button.chat-task-row__trigger')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');

    // Expand ChatWorkGroup -> Open diff forwards workspaceId + workspaceName derived from workspacePath
    fireEvent.click(container.querySelector('.chat-work-group__toggle') as HTMLButtonElement);
    fireEvent.click(screen.getByTestId('chat-action-open-diff'));
    expect(openDiffSpy).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      focusPaths: ['src/demo.ts'],
      selectedPath: 'src/demo.ts',
    });
    openDiffSpy.mockRestore();
  });
});
