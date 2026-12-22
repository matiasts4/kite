import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useRef } from 'react';

const invokeCommandMock = vi.fn();
vi.mock('../../../../lib/ipc', () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
  isTauriEnvironment: () => true,
  listConnections: vi.fn().mockResolvedValue([]),
  subscribeEvent: vi.fn().mockResolvedValue(() => {}),
  regenerateChatThreadTitle: vi.fn(),
  rewindThreadTranscript: vi.fn(),
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

import {
  CHAT_GRID_STORAGE_KEY,
  CHAT_THREAD_STORAGE_PREFIX,
  hydrateInitialChatState,
} from '../hooks/useChatGridPersistence';
import { isEphemeralDraftId } from '../ephemeralDraft';
import { useHealMissingGridThreads } from './embeddedHydration';
import { useChatSession } from '../useChatSession';
import type { ExtendedChatThread } from '../types';
import { act } from '@testing-library/react';

function seedExistingGlobalConversation(threadId = 'thread-existing') {
  const existingThread: ExtendedChatThread = {
    schemaVersion: 1,
    revision: '1',
    id: threadId,
    profileId: null,
    provider: 'antigravity',
    providerSessionId: null,
    title: 'Existing conversation',
    items: [
      {
        id: 'item-1',
        kind: 'user',
        text: 'Existing user prompt',
        title: null,
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
        attachments: [],
      },
    ],
    plans: [],
    subagentRuns: [],
    mode: 'acceptEdits',
    plan: false,
    model: null,
    effort: null,
    orchestrator: null,
    agent: null,
    status: 'idle',
    hasContent: true,
    usage: { inputTokens: 10, outputTokens: 20, costUsd: 0 },
    workspaceId: 'ws-1',
    pinned: false,
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 2000,
  };
  localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}${threadId}`, JSON.stringify(existingThread));
  localStorage.setItem(
    CHAT_GRID_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 2,
      threadIds: [threadId],
      focusedThreadId: threadId,
      root: { type: 'leaf', id: 'leaf-existing', threadId },
      focusedLeafId: 'leaf-existing',
    }),
  );
  return existingThread;
}

describe('embedded split ChatView hydration isolation', () => {
  afterEach(() => {
    localStorage.clear();
    invokeCommandMock.mockReset();
  });

  it('hydrates an embedded ephemeral draft synchronously on frame 0 without falling back to the global saved thread', () => {
    seedExistingGlobalConversation('thread-existing');

    const withDraftId = hydrateInitialChatState(undefined, 'draft-new-1', {
      embedded: true,
      defaultProvider: 'antigravity',
      workspaceId: 'ws-1',
    });

    expect(withDraftId.hydrated).toBe(true);
    expect(withDraftId.grid.threadIds).toEqual(['draft-new-1']);
    expect(withDraftId.grid.focusedThreadId).toBe('draft-new-1');
    expect(withDraftId.threadsMap['thread-existing']).toBeUndefined();
    expect(withDraftId.threadsMap['draft-new-1']?.items).toEqual([]);

    const withNullId = hydrateInitialChatState(undefined, null, {
      embedded: true,
      defaultProvider: 'antigravity',
      workspaceId: 'ws-1',
    });

    expect(withNullId.hydrated).toBe(true);
    expect(withNullId.grid.threadIds).toHaveLength(1);
    const createdId = withNullId.grid.threadIds[0];
    expect(isEphemeralDraftId(createdId)).toBe(true);
    expect(withNullId.threadsMap['thread-existing']).toBeUndefined();
    expect(withNullId.threadsMap[createdId]?.items).toEqual([]);
  });

  it('isolates an embedded real thread from unrelated global saved grid panes', () => {
    seedExistingGlobalConversation('thread-existing');
    const secondThread: ExtendedChatThread = {
      ...seedExistingGlobalConversation('thread-existing'),
      id: 'thread-second',
      title: 'Second thread',
    };
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}thread-second`, JSON.stringify(secondThread));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 2,
        threadIds: ['thread-existing', 'thread-second'],
        focusedThreadId: 'thread-existing',
        root: {
          type: 'split',
          id: 'split-1',
          axis: 'vertical',
          ratios: [0.5, 0.5],
          children: [
            { type: 'leaf', id: 'leaf-1', threadId: 'thread-existing' },
            { type: 'leaf', id: 'leaf-2', threadId: 'thread-second' },
          ],
        },
        focusedLeafId: 'leaf-1',
      }),
    );

    const embeddedReal = hydrateInitialChatState(undefined, 'thread-second', {
      embedded: true,
      defaultProvider: 'antigravity',
      workspaceId: 'ws-1',
    });

    expect(embeddedReal.hydrated).toBe(true);
    expect(embeddedReal.grid.threadIds).toEqual(['thread-second']);
    expect(embeddedReal.grid.focusedThreadId).toBe('thread-second');
    expect(embeddedReal.threadsMap['thread-existing']).toBeUndefined();
  });

  it('hydrates a primary ephemeral draft synchronously on frame 0 without falling back to global saved grid', () => {
    seedExistingGlobalConversation('thread-existing');

    const primaryDraft = hydrateInitialChatState(undefined, 'draft-primary-1', {
      embedded: false,
      defaultProvider: 'antigravity',
      workspaceId: 'ws-1',
    });

    expect(primaryDraft.hydrated).toBe(true);
    expect(primaryDraft.grid.threadIds).toEqual(['draft-primary-1']);
    expect(primaryDraft.threadsMap['draft-primary-1']?.items).toEqual([]);
    expect(primaryDraft.threadsMap['thread-existing']).toBeUndefined();
  });

  it('self-heals missing draft and real thread leaves via useHealMissingGridThreads', () => {
    const setThreadsMap = vi.fn();
    const setIsLoadingInitial = vi.fn();
    const ensureThreadLoaded = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      const enabledRef = useRef(true);
      const activeSwitchTargetRef = useRef<string | null>(null);
      const threadsMapRef = useRef<Record<string, ExtendedChatThread>>({});
      useHealMissingGridThreads({
        enabledRef,
        gridThreadIds: ['draft-orphan-1', 'real-orphan-2'],
        agentId: null,
        workspaceId: 'ws-1',
        defaultProvider: 'antigravity',
        activeSwitchTargetRef,
        threadsMapRef,
        setThreadsMap,
        setIsLoadingInitial,
        threadWithResolvedBinding: (t) => t,
        ensureThreadLoaded,
      });
    });

    expect(setThreadsMap).toHaveBeenCalledTimes(1);
    expect(setIsLoadingInitial).toHaveBeenCalledWith(false);
    expect(ensureThreadLoaded).toHaveBeenCalledTimes(1);
    expect(ensureThreadLoaded).toHaveBeenCalledWith('real-orphan-2');
  });

  it('keeps active ephemeral draft hydrated when switching back and forth between two New thread tabs', async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'load_thread_grid') return { grid: null };
      if (cmd === 'list_chat_summaries') return { summaries: [] };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [], defaultModel: null };
      if (cmd === 'list_provider_agents') return { provider: 'antigravity', agents: [] };
      return null;
    });

    const { result, rerender } = renderHook(
      ({ threadId }: { threadId: string | null }) =>
        useChatSession({
          workspaceId: 'ws-1',
          threadId,
          ownsNewThreadRequests: true,
        }),
      { initialProps: { threadId: 'draft-first-1' as string | null } },
    );

    expect(result.current.threadsMap['draft-first-1']).toBeDefined();

    // Create a second distinct draft (mirrors clicking + -> Agent Thread with different scope).
    let secondDraftId: string | undefined;
    await act(async () => {
      secondDraftId = await result.current.handleCreateNewThread(null);
    });
    expect(secondDraftId).toBeDefined();
    expect(isEphemeralDraftId(secondDraftId)).toBe(true);
    rerender({ threadId: secondDraftId ?? null });
    expect(result.current.threadsMap[secondDraftId!]).toBeDefined();

    // Switch back to Tab 1 (draft-first-1) and then Tab 2 again.
    rerender({ threadId: 'draft-first-1' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.gridThreadIds).toEqual(['draft-first-1']);
    expect(result.current.threadsMap['draft-first-1']).toBeDefined();

    rerender({ threadId: secondDraftId ?? null });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.gridThreadIds).toEqual([secondDraftId!]);
    expect(result.current.threadsMap[secondDraftId!]).toBeDefined();
  });

  it('heals missing draft leaf when live threadsMap loses an entry that threadsMapRef once held', () => {
    const setThreadsMap = vi.fn();
    const setIsLoadingInitial = vi.fn();
    const ensureThreadLoaded = vi.fn().mockResolvedValue(undefined);
    const staleDraft: ExtendedChatThread = {
      ...seedExistingGlobalConversation('draft-heal-1'),
      id: 'draft-heal-1',
      items: [],
    };

    const { rerender } = renderHook(
      ({ threadsMap }: { threadsMap: Record<string, ExtendedChatThread> }) => {
        const enabledRef = useRef(true);
        const activeSwitchTargetRef = useRef<string | null>(null);
        const threadsMapRef = useRef<Record<string, ExtendedChatThread>>({ 'draft-heal-1': staleDraft });
        useHealMissingGridThreads({
          enabledRef,
          gridThreadIds: ['draft-heal-1'],
          threadsMap,
          agentId: null,
          workspaceId: 'ws-1',
          defaultProvider: 'antigravity',
          activeSwitchTargetRef,
          threadsMapRef,
          setThreadsMap,
          setIsLoadingInitial,
          threadWithResolvedBinding: (t) => t,
          ensureThreadLoaded,
        });
      },
      { initialProps: { threadsMap: { 'draft-heal-1': staleDraft } as Record<string, ExtendedChatThread> } },
    );

    expect(setThreadsMap).not.toHaveBeenCalled();

    rerender({ threadsMap: {} });
    expect(setThreadsMap).toHaveBeenCalledTimes(1);
    expect(setIsLoadingInitial).toHaveBeenCalledWith(false);
  });
});
