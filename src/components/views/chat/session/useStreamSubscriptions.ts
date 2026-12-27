import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { isTauriEnvironment, type ChatThreadTitleUpdatedPayload } from '../../../../lib/ipc';
import type { ProviderSlashCommand } from '../../../../types';
import {
  THREAD_SPLIT_ACTION_EVENT,
  consumePendingThreadSplit,
  type ThreadSplitActionDetail,
} from '../../../../lib/threadSplitNav';
import type { ExtendedChatThread } from '../types';
import type { ChatDraftConfig } from '../hooks/useChatDraftConfig';
import { loadChatSummariesWithFallback } from '../hooks/useChatGridPersistence';
import type { InFlightSendEntry } from '../hooks/useChatTurnActions';
import { getAllThreadLeaves, findLeafByThreadId, type ThreadSplitNode } from '../threadSplitTree';

export interface UseStreamSubscriptionsParams {
  agentId: string | null | undefined;
  workspaceId: string | null;
  embedded: boolean;
  draftConfig: ChatDraftConfig;
  isMountedRef: MutableRefObject<boolean>;
  focusedThreadIdRef: MutableRefObject<string | null>;
  gridThreadIdsRef: MutableRefObject<string[]>;
  splitTreeRef: MutableRefObject<ThreadSplitNode | null>;
  focusedLeafIdRef: MutableRefObject<string | null>;
  activePollThreadsRef: MutableRefObject<Map<string, string>>;
  inFlightSendsRef: MutableRefObject<Map<string, InFlightSendEntry>>;
  checkLiveRunsRef: MutableRefObject<() => Promise<void>>;
  reconcileThreadRef?: MutableRefObject<(threadId: string) => Promise<void>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  setKnownThreadsList: Dispatch<SetStateAction<ExtendedChatThread[]>>;
  stageDroppedAttachments: (threadId: string, paths: string[]) => Promise<void>;
  markRecentlyUpdatedTitle: (threadId: string) => void;
  handleStartThreadFromHome: (promptText: string) => Promise<void>;
  handleUpdateConfig: (
    threadId: string,
    patch: { workspaceId?: string | null }
  ) => Promise<void>;
  handleSplitLeaf: (leafId: string, axis: 'vertical' | 'horizontal', threadId: string | null) => void;
  handleOpenThreadInSplitWithSync: (threadId: string, axis: 'vertical' | 'horizontal') => string | null;
  handleCloseLeafWithSync: (leafId: string) => void;
  handleEqualizePanes: () => void;
}

export function useStreamSubscriptions({
  agentId,
  workspaceId,
  embedded,
  draftConfig,
  isMountedRef,
  focusedThreadIdRef,
  gridThreadIdsRef,
  splitTreeRef,
  focusedLeafIdRef,
  activePollThreadsRef,
  inFlightSendsRef,
  checkLiveRunsRef,
  reconcileThreadRef,
  setThreadsMap,
  setKnownThreadsList,
  stageDroppedAttachments,
  markRecentlyUpdatedTitle,
  handleStartThreadFromHome,
  handleUpdateConfig,
  handleSplitLeaf,
  handleOpenThreadInSplitWithSync,
  handleCloseLeafWithSync,
  handleEqualizePanes,
}: UseStreamSubscriptionsParams): void {
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type !== 'drop') return;
        if (payload.paths.length === 0) return;
        const threadId = focusedThreadIdRef.current || (agentId ? `draft-${agentId}` : null);
        if (!threadId) return;
        void stageDroppedAttachments(threadId, payload.paths);
      })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [agentId, focusedThreadIdRef, stageDroppedAttachments]);

  useEffect(() => {
    const tauriInternals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (!isTauriEnvironment() || typeof tauriInternals?.transformCallback !== 'function') return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<ChatThreadTitleUpdatedPayload>('chat-thread-title-updated', (event) => {
          if (cancelled || !isMountedRef.current) return;
          const payload = event.payload;
          if (!payload?.threadId || typeof payload.title !== 'string') return;
          const {
            threadId: targetId,
            title: nextTitle,
            titleOrigin: nextOriginRaw,
            updatedAtUnixMs,
          } = payload;
          const nextOrigin = typeof nextOriginRaw === 'string' ? nextOriginRaw : undefined;
          let matched = false;

          setThreadsMap((prev) => {
            const existing = prev[targetId];
            if (!existing) return prev;
            matched = true;
            const nextUpdated =
              typeof updatedAtUnixMs === 'number' ? updatedAtUnixMs : existing.updatedAtUnixMs;
            const resolvedOrigin = nextOrigin ?? existing.titleOrigin;
            if (
              existing.title === nextTitle &&
              existing.titleOrigin === resolvedOrigin &&
              existing.updatedAtUnixMs === nextUpdated
            ) {
              return prev;
            }
            return {
              ...prev,
              [targetId]: {
                ...existing,
                title: nextTitle,
                ...(nextOrigin !== undefined ? { titleOrigin: nextOrigin } : {}),
                ...(typeof updatedAtUnixMs === 'number' ? { updatedAtUnixMs } : {}),
              },
            };
          });

          setKnownThreadsList((prev) => {
            let changed = false;
            const next = prev.map((t) => {
              if (t.id !== targetId) return t;
              matched = true;
              const nextUpdated =
                typeof updatedAtUnixMs === 'number' ? updatedAtUnixMs : t.updatedAtUnixMs;
              const resolvedOrigin = nextOrigin ?? t.titleOrigin;
              if (
                t.title === nextTitle &&
                t.titleOrigin === resolvedOrigin &&
                t.updatedAtUnixMs === nextUpdated
              ) {
                return t;
              }
              changed = true;
              return {
                ...t,
                title: nextTitle,
                ...(nextOrigin !== undefined ? { titleOrigin: nextOrigin } : {}),
                ...(typeof updatedAtUnixMs === 'number' ? { updatedAtUnixMs } : {}),
              };
            });
            return changed ? next : prev;
          });

          if (matched) {
            markRecentlyUpdatedTitle(targetId);
          }
        })
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.warn('[ChatView] Failed to subscribe to chat-thread-title-updated:', err);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isMountedRef, markRecentlyUpdatedTitle, setKnownThreadsList, setThreadsMap]);

  useEffect(() => {
    const tauriInternals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (!isTauriEnvironment() || typeof tauriInternals?.transformCallback !== 'function') return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ threadId?: string; reason?: string }>('chat-thread-repaired', (event) => {
          if (cancelled || !isMountedRef.current) return;
          const targetId = event.payload?.threadId;
          if (!targetId) return;
          if (
            event.payload?.reason === 'compacting' ||
            event.payload?.reason === 'queued_turn_started'
          ) {
            void checkLiveRunsRef.current();
            return;
          }
          if (inFlightSendsRef.current.has(targetId) || activePollThreadsRef.current.has(targetId)) {
            return;
          }
          if (
            focusedThreadIdRef.current === targetId ||
            gridThreadIdsRef.current.includes(targetId)
          ) {
            void reconcileThreadRef?.current(targetId);
          }
        })
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.warn('[ChatView] Failed to subscribe to chat-thread-repaired:', err);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [activePollThreadsRef, focusedThreadIdRef, gridThreadIdsRef, inFlightSendsRef, isMountedRef, reconcileThreadRef]);

  useEffect(() => {
    const tauriInternals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (!isTauriEnvironment() || typeof tauriInternals?.transformCallback !== 'function') return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ threadId?: string; availableCommands?: ProviderSlashCommand[] }>(
          'chat-thread-commands-updated',
          (event) => {
            if (cancelled || !isMountedRef.current) return;
            const payload = event.payload;
            if (!payload?.threadId || !Array.isArray(payload.availableCommands)) return;
            const targetId = payload.threadId;
            const nextCommands = payload.availableCommands;

            setThreadsMap((prev) => {
              const existing = prev[targetId];
              if (!existing) return prev;
              return {
                ...prev,
                [targetId]: {
                  ...existing,
                  availableCommands: nextCommands,
                },
              };
            });

            setKnownThreadsList((prev) => {
              let changed = false;
              const next = prev.map((t) => {
                if (t.id !== targetId) return t;
                changed = true;
                return {
                  ...t,
                  availableCommands: nextCommands,
                };
              });
              return changed ? next : prev;
            });
          }
        )
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.warn('[ChatView] Failed to subscribe to chat-thread-commands-updated:', err);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isMountedRef, setKnownThreadsList, setThreadsMap]);

  useEffect(() => {
    let cancelled = false;
    let seq = 0;
    const handleThreadsChanged = () => {
      const mySeq = ++seq;
      void loadChatSummariesWithFallback(agentId).then((summaries) => {
        if (!cancelled && isMountedRef.current && mySeq === seq) {
          setKnownThreadsList(summaries);
          const hasUnattachedRunningVisibleThread = summaries.some(
            (summary) =>
              (gridThreadIdsRef.current.includes(summary.id) ||
                focusedThreadIdRef.current === summary.id) &&
              summary.status === 'running' &&
              !activePollThreadsRef.current.has(summary.id) &&
              !inFlightSendsRef.current.has(summary.id)
          );
          if (hasUnattachedRunningVisibleThread) {
            void checkLiveRunsRef.current();
          }
          setThreadsMap((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const summary of summaries) {
              const existing = next[summary.id];
              if (!existing) continue;
              if (
                existing.title !== summary.title ||
                existing.titleOrigin !== summary.titleOrigin ||
                (existing.workspaceId ?? null) !== (summary.workspaceId ?? null) ||
                (existing.workingDirectory ?? null) !== (summary.workingDirectory ?? null) ||
                existing.pinned !== summary.pinned
              ) {
                next[summary.id] = {
                  ...existing,
                  title: summary.title,
                  titleOrigin: summary.titleOrigin,
                  workspaceId: summary.workspaceId,
                  workingDirectory: summary.workingDirectory ?? null,
                  pinned: summary.pinned,
                };
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
      });
    };
    window.addEventListener('kite:threads-changed', handleThreadsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:threads-changed', handleThreadsChanged);
    };
  }, [
    activePollThreadsRef,
    agentId,
    checkLiveRunsRef,
    focusedThreadIdRef,
    gridThreadIdsRef,
    inFlightSendsRef,
    isMountedRef,
    setKnownThreadsList,
    setThreadsMap,
  ]);

  const startThreadFromHomeRef = useRef(handleStartThreadFromHome);
  startThreadFromHomeRef.current = handleStartThreadFromHome;

  useEffect(() => {
    if (agentId) return;
    const handleOpenTask = (e: Event) => {
      const custom = e as CustomEvent<{ taskId: string; title: string; description: string }>;
      if (!custom.detail) return;
      const { taskId, title, description } = custom.detail;
      const prompt = `Solve task [${taskId}]: ${title}\n\n${description}`.trim();
      void startThreadFromHomeRef.current(prompt);
    };
    window.addEventListener('kite:open-task-in-chat', handleOpenTask);
    return () => window.removeEventListener('kite:open-task-in-chat', handleOpenTask);
  }, [draftConfig, agentId, workspaceId, embedded]);

  const splitActionHandlerRef = useRef<(detail: ThreadSplitActionDetail) => void>(() => {});
  splitActionHandlerRef.current = (detail: ThreadSplitActionDetail) => {
    if (agentId || embedded) return;
    if (detail.action === 'split-picker') {
      const targetLeafId =
        detail.targetLeafId ??
        focusedLeafIdRef.current ??
        getAllThreadLeaves(splitTreeRef.current)[0]?.id;
      if (targetLeafId) {
        handleSplitLeaf(targetLeafId, detail.axis, null);
      }
      return;
    }
    if (detail.action === 'open-in-split') {
      handleOpenThreadInSplitWithSync(detail.threadId, detail.axis);
      return;
    }
    if (detail.action === 'close-focused') {
      const leaves = getAllThreadLeaves(splitTreeRef.current);
      if (leaves.length <= 1) return;
      const targetLeafId = focusedLeafIdRef.current ?? leaves[0]?.id;
      if (targetLeafId) {
        handleCloseLeafWithSync(targetLeafId);
      }
      return;
    }
    if (detail.action === 'equalize') {
      handleEqualizePanes();
      return;
    }
    if (detail.action === 'remove-thread') {
      const leaf = findLeafByThreadId(splitTreeRef.current, detail.threadId);
      if (leaf) {
        handleCloseLeafWithSync(leaf.id);
      }
      return;
    }
    if (detail.action === 'keep-only') {
      const keepSet = new Set(detail.threadIds.filter(Boolean));
      if (keepSet.size === 0) return;
      const leaves = getAllThreadLeaves(splitTreeRef.current);
      const matchingLeaves = leaves.filter((leaf) => leaf.threadId && keepSet.has(leaf.threadId));
      if (matchingLeaves.length === 0) return;
      for (const leaf of leaves) {
        if (!leaf.threadId || !keepSet.has(leaf.threadId)) {
          handleCloseLeafWithSync(leaf.id);
        }
      }
      handleEqualizePanes();
    }
  };

  useEffect(() => {
    if (agentId || embedded) return;
    const pending = consumePendingThreadSplit();
    if (pending) {
      splitActionHandlerRef.current(pending);
    }
    const onSplitAction = (event: Event) => {
      const detail = (event as CustomEvent<ThreadSplitActionDetail>).detail;
      if (!detail) return;
      consumePendingThreadSplit();
      splitActionHandlerRef.current(detail);
    };
    window.addEventListener(THREAD_SPLIT_ACTION_EVENT, onSplitAction);
    return () => {
      window.removeEventListener(THREAD_SPLIT_ACTION_EVENT, onSplitAction);
    };
  }, [agentId, embedded]);

  const handleUpdateConfigRef = useRef(handleUpdateConfig);
  handleUpdateConfigRef.current = handleUpdateConfig;

  useEffect(() => {
    if (agentId) return;
    const onAssignWorkspace = (e: Event) => {
      const custom = e as CustomEvent<{ threadId?: string; workspaceId?: string | null }>;
      const workspaceIdToAssign = custom.detail?.workspaceId;
      if (workspaceIdToAssign === undefined) return;
      const targetThreadId =
        custom.detail?.threadId ?? focusedThreadIdRef.current ?? null;
      if (!targetThreadId) return;
      void handleUpdateConfigRef.current(targetThreadId, {
        workspaceId: workspaceIdToAssign,
      });
    };
    window.addEventListener('kite:assign-thread-workspace', onAssignWorkspace);
    return () => {
      window.removeEventListener('kite:assign-thread-workspace', onAssignWorkspace);
    };
  }, [agentId, focusedThreadIdRef]);
}
