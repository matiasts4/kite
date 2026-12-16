import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  CHAT_GRID_STORAGE_KEY,
  CHAT_SUMMARIES_STORAGE_KEY,
  CHAT_THREAD_STORAGE_PREFIX,
} from './hooks/useChatGridPersistence';
import { useChatSession } from './useChatSession';
import { invokeCommand } from '../../../lib/ipc';
import type { AgentProfile } from '../../../types';

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  const invokeCommandMock = vi.fn();
  return {
    ...actual,
    invokeCommand: invokeCommandMock,
    rewindThreadTranscript: (threadId: string, messageId: string) =>
      invokeCommandMock('rewind_thread_transcript', { threadId, messageId }),
    isTauriEnvironment: () => true,
    subscribeEvent: vi.fn().mockResolvedValue(() => {}),
    listConnections: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

const SHIP_GUARD: AgentProfile = {
  id: 'ship-guard',
  name: 'Ship Guard',
  engine: 'antigravity',
  purpose: 'Release gate',
  avatar: null,
  createdAtUnixMs: 1,
  pinned: false,
  order: 0,
  defaultMode: 'acceptEdits',
  defaultModel: 'gemini-3-pro',
};

describe('useChatSession agent vs thread isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('keeps handleStartThreadFromHome and handleCreateNewThread in agent mode without overwriting thread grid', async () => {
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['general-t1'], focusedThreadId: 'general-t1' })
    );

    let seq = 0;
    const selectEvents: Array<{ threadId?: string; agentId?: string; mode?: string }> = [];
    const onSelect = (e: Event) => {
      selectEvents.push((e as CustomEvent).detail);
    };
    window.addEventListener('kite:select-thread', onSelect);

    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_agent_chat_summaries') return { summaries: [] };
      if (cmd === 'create_agent_chat') {
        seq += 1;
        return {
          id: `agent-t-${seq}`,
          title: 'New Agent Chat',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'ship-guard',
          status: 'idle',
          items: [],
          createdAtUnixMs: 10 + seq,
          updatedAtUnixMs: 10 + seq,
        };
      }
      if (cmd === 'start_agent_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-agent-1',
          thread: {
            id: 'agent-t-1',
            title: 'Agent Chat',
            provider: 'antigravity',
            mode: 'acceptEdits',
            profileId: 'ship-guard',
            status: 'running',
            items: [{ id: 'u1', kind: 'user', text: 'Check changes' }],
          },
        };
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    try {
      const { result } = renderHook(() =>
        useChatSession({
          workspaceId: 'ws-1',
          agentId: 'ship-guard',
          agentEngine: 'antigravity',
          threadId: null,
          agents: [SHIP_GUARD],
        })
      );

      await waitFor(() => {
        expect(result.current.isLoadingInitial).toBe(false);
      });

      await act(async () => {
        await result.current.handleStartThreadFromHome('Check changes');
      });

      await waitFor(() => {
        expect(result.current.threadsMap['agent-t-1']?.items?.length).toBeGreaterThan(0);
      });

      // Opens an in-memory ephemeral draft (zero create_agent_chat IPC) because agent-t-1 already has messages
      let draftId: string | undefined;
      await act(async () => {
        draftId = await result.current.handleCreateNewThread('ws-1');
      });
      expect(draftId?.startsWith('draft-')).toBe(true);
      expect(
        vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'create_agent_chat')
      ).toHaveLength(1);
      expect(result.current.knownThreadsList.some((t) => t.id === draftId)).toBe(false);

      // Reusing the open ephemeral draft stays in agent mode and still triggers zero IPC
      let reusedId: string | undefined;
      await act(async () => {
        reusedId = await result.current.handleCreateNewThread('ws-1');
      });
      expect(reusedId).toBe(draftId);
      expect(
        vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'create_agent_chat')
      ).toHaveLength(1);

      expect(selectEvents).toEqual([
        { threadId: 'agent-t-1', agentId: 'ship-guard', mode: 'agent' },
        { threadId: draftId, agentId: 'ship-guard', mode: 'agent' },
        { threadId: draftId, agentId: 'ship-guard', mode: 'agent' },
      ]);
      expect(
        vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'save_thread_grid')
      ).toHaveLength(0);
      expect(JSON.parse(localStorage.getItem(CHAT_GRID_STORAGE_KEY) || '{}')).toEqual({
        threadIds: ['general-t1'],
        focusedThreadId: 'general-t1',
      });
    } finally {
      window.removeEventListener('kite:select-thread', onSelect);
    }
  });

  it('never loads a general Thread-mode chat or foreign agent thread into Agent tabs', async () => {
    const ownedThread = {
      id: 'ship-own-1',
      title: 'Ship Guard Chat',
      provider: 'antigravity',
      profileId: 'ship-guard',
      status: 'idle',
      items: [{ id: 'u-own', kind: 'user', text: 'Own task' }],
    };
    const generalThread = {
      id: 'general-t1',
      title: 'Quiero corregir rápidamente...',
      provider: 'claude',
      profileId: null,
      status: 'idle',
      items: [{ id: 'u-gen', kind: 'user', text: 'General thread' }],
    };
    const foreignAgentThread = {
      id: 'foreign-t1',
      title: 'Other Specialist Chat',
      provider: 'antigravity',
      profileId: 'other-agent',
      status: 'idle',
      items: [{ id: 'u-other', kind: 'user', text: 'Foreign' }],
    };

    localStorage.setItem(
      CHAT_SUMMARIES_STORAGE_KEY,
      JSON.stringify([ownedThread, generalThread, foreignAgentThread])
    );
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}ship-own-1`, JSON.stringify(ownedThread));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}general-t1`, JSON.stringify(generalThread));
    localStorage.setItem(
      `${CHAT_THREAD_STORAGE_PREFIX}foreign-t1`,
      JSON.stringify(foreignAgentThread)
    );

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [ownedThread] };
      if (cmd === 'load_agent_chat_thread') {
        return tid === 'ship-own-1' ? ownedThread : null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result, rerender } = renderHook(
      ({ threadId }: { threadId: string | null }) =>
        useChatSession({
          workspaceId: 'ws-1',
          agentId: 'ship-guard',
          agentEngine: 'antigravity',
          threadId,
          agents: [SHIP_GUARD],
        }),
      { initialProps: { threadId: 'general-t1' as string | null } }
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('ship-own-1');
    });

    rerender({ threadId: 'general-t1' });
    rerender({ threadId: 'foreign-t1' });

    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.focusedThreadId).toBe('ship-own-1');
    expect(result.current.knownThreadsList.map((t) => t.id)).toEqual(['ship-own-1']);
    expect(result.current.threadsMap['general-t1']).toBeUndefined();
    expect(result.current.threadsMap['foreign-t1']).toBeUndefined();
  });

  it('preserves typed unsent draft across agent chat tab switches and restores it on New Chat', async () => {
    const existingAgentThread = {
      id: 'ship-own-keep',
      title: 'Release Verification',
      provider: 'antigravity',
      profileId: 'ship-guard',
      status: 'idle',
      items: [{ id: 'u-keep', kind: 'user', text: 'Check release' }],
    };

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [existingAgentThread] };
      if (cmd === 'load_agent_chat_thread') {
        return tid === 'ship-own-keep' ? existingAgentThread : null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: 'ship-guard',
        agentEngine: 'antigravity',
        threadId: null,
        agents: [SHIP_GUARD],
      })
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('ship-own-keep');
    });

    let draftId = '';
    await act(async () => {
      draftId = (await result.current.handleCreateNewThread()) || '';
    });
    expect(draftId.startsWith('draft-')).toBe(true);

    act(() => {
      result.current.setPromptMap((prev) => ({
        ...prev,
        [draftId]: 'Agent unsent prompt',
      }));
    });

    await act(async () => {
      await result.current.handleLoadThread('ship-own-keep');
    });
    expect(result.current.focusedThreadId).toBe('ship-own-keep');
    expect(result.current.promptMap[draftId]).toBe('Agent unsent prompt');

    let restoredDraftId = '';
    await act(async () => {
      restoredDraftId = (await result.current.handleCreateNewThread()) || '';
    });
    expect(restoredDraftId).toBe(draftId);
    expect(result.current.focusedThreadId).toBe(draftId);
    expect(result.current.promptMap[draftId]).toBe('Agent unsent prompt');
  });

  it('truncates threadsMap immediately in handleRewindThread so resending after edit never stacks old user messages', async () => {
    const initialItems = [
      { id: 'u-0', kind: 'user', text: 'Earlier message' },
      { id: 'a-0', kind: 'assistant', text: 'Earlier reply' },
      { id: 'u-1', kind: 'user', text: 'First draft to edit' },
    ];
    let storedItems = [...initialItems];

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const a = args as Record<string, any> | undefined;
      if (cmd === 'list_agent_chat_summaries') {
        return {
          summaries: [
            {
              id: 'argos-rewind-1',
              title: 'Argos Rewind',
              provider: 'antigravity',
              profileId: 'ship-guard',
              status: 'idle',
              items: storedItems,
            },
          ],
        };
      }
      if (cmd === 'load_agent_chat_thread') {
        return {
          id: 'argos-rewind-1',
          title: 'Argos Rewind',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'ship-guard',
          status: 'idle',
          items: storedItems,
        };
      }
      if (cmd === 'rewind_thread_transcript') {
        const idx = storedItems.findIndex((i) => i.id === a?.messageId && i.kind === 'user');
        const text = idx >= 0 ? storedItems[idx].text : null;
        if (idx >= 0) storedItems = storedItems.slice(0, idx);
        return {
          text,
          thread: {
            id: 'argos-rewind-1',
            title: 'Argos Rewind',
            provider: 'antigravity',
            mode: 'acceptEdits',
            profileId: 'ship-guard',
            status: 'idle',
            stoppedByBuilder: false,
            items: storedItems,
          },
          error: null,
        };
      }
      if (cmd === 'start_agent_chat_turn') {
        storedItems = [
          ...storedItems,
          { id: a?.userItemId || 'u-2', kind: 'user', text: a?.prompt || '' },
        ];
        return {
          schemaVersion: 1,
          runId: 'run-after-rewind',
          thread: {
            id: 'argos-rewind-1',
            title: 'Argos Rewind',
            provider: 'antigravity',
            mode: 'acceptEdits',
            profileId: 'ship-guard',
            status: 'running',
            items: storedItems,
          },
        };
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: 'ship-guard',
        agentEngine: 'antigravity',
        threadId: 'argos-rewind-1',
        agents: [SHIP_GUARD],
      })
    );

    await waitFor(() => {
      expect(result.current.threadsMap['argos-rewind-1']?.items.map((i) => i.id)).toEqual([
        'u-0',
        'a-0',
        'u-1',
      ]);
    });

    await act(async () => {
      await result.current.handleRewindThread('argos-rewind-1', 'u-1');
    });

    expect(result.current.threadsMap['argos-rewind-1']?.items.map((i) => i.id)).toEqual([
      'u-0',
      'a-0',
    ]);

    await act(async () => {
      await result.current.handleSendPrompt('argos-rewind-1', 'Edited message v2');
    });

    const userTexts = (result.current.threadsMap['argos-rewind-1']?.items ?? [])
      .filter((i) => i.kind === 'user')
      .map((i) => i.text);
    expect(userTexts).toEqual(['Earlier message', 'Edited message v2']);
  });

  it('keeps optimistic agent draft prompt visible across materialization while start_agent_chat_turn is pending', async () => {
    let resolveTurn!: (val: unknown) => void;
    const pendingTurn = new Promise((resolve) => {
      resolveTurn = resolve;
    });
    let loadAgentCalls = 0;

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const a = args as Record<string, any> | undefined;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [] };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'create_agent_chat') {
        return {
          id: 'agent-real-draft-1',
          title: 'New Chat',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'ship-guard',
          status: 'idle',
          items: [],
        };
      }
      if (cmd === 'load_agent_chat_thread') {
        loadAgentCalls += 1;
        return {
          id: a?.threadId || 'agent-real-draft-1',
          title: 'New Chat',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'ship-guard',
          status: 'idle',
          items: [],
        };
      }
      if (cmd === 'start_agent_chat_turn') return pendingTurn;
      if (cmd === 'poll_chat_turn') return { cursor: 0, finished: true, items: [], status: 'idle' };
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: 'ship-guard',
        agentEngine: 'antigravity',
        threadId: null,
        agents: [SHIP_GUARD],
      })
    );

    let draftId = '';
    await act(async () => {
      draftId = (await result.current.handleCreateNewThread()) || '';
    });
    expect(draftId.startsWith('draft-')).toBe(true);

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = result.current.handleSendPrompt(draftId, 'Never disappear in agent draft');
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('agent-real-draft-1');
    });

    // While start_agent_chat_turn is pending, stale reconciler must NOT overwrite the optimistic prompt.
    expect(loadAgentCalls).toBe(0);
    expect(result.current.threadsMap['agent-real-draft-1']?.status).toBe('running');
    expect(
      result.current.threadsMap['agent-real-draft-1']?.items.some(
        (i) => i.kind === 'user' && i.text === 'Never disappear in agent draft',
      ),
    ).toBe(true);

    await act(async () => {
      resolveTurn({
        schemaVersion: 1,
        runId: 'agent-run-draft-1',
        thread: {
          id: 'agent-real-draft-1',
          title: 'Never disappear in agent draft',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'ship-guard',
          status: 'running',
          items: [
            { id: 'u-agent-1', kind: 'user', text: 'Never disappear in agent draft' },
            { id: 'a-agent-1', kind: 'assistant', text: '', streaming: true },
          ],
        },
      });
      await sendPromise;
    });
  });
});
