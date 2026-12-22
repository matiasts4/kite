import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import {
  buildEphemeralDraftThread,
  createEphemeralDraftId,
  isEphemeralDraftId,
} from '../ephemeralDraft';
import { createDraftConfig } from '../hooks/useChatDraftConfig';
import { createThreadLeaf } from '../threadSplitTree';
import type { ChatProvider, ExtendedChatThread } from '../types';
import { DEFAULT_TAIL_LIMIT, loadThreadDeduplicated } from './threadPrefetch';
import type { SavedGridState } from '../hooks/useChatGridPersistence';

export interface EmbeddedInitialHydrationResult {
  hydrated: boolean;
  summaries: ExtendedChatThread[];
  threadsMap: Record<string, ExtendedChatThread>;
  grid: SavedGridState;
}

/**
 * Synchronously hydrates an embedded workbench ChatView pane without touching
 * the global multi-pane saved grid (`kite.chat.grid.v1`).
 */
export function hydrateEmbeddedInitialChatState(params: {
  initialThreadId?: string | null;
  summaries: ExtendedChatThread[];
  defaultProvider?: ChatProvider;
  workspaceId?: string | null;
  readCachedThread: (threadId: string) => ExtendedChatThread | null;
}): EmbeddedInitialHydrationResult {
  const { initialThreadId, summaries, defaultProvider, workspaceId, readCachedThread } = params;
  const threadsMap: Record<string, ExtendedChatThread> = {};

  if (!initialThreadId || isEphemeralDraftId(initialThreadId)) {
    const draftId =
      initialThreadId && isEphemeralDraftId(initialThreadId)
        ? initialThreadId
        : createEphemeralDraftId();
    const draftConfig = createDraftConfig(defaultProvider ?? 'antigravity', null, null);
    const draft = buildEphemeralDraftThread({
      id: draftId,
      agentId: null,
      workspaceId: workspaceId ?? null,
      draftConfig,
    });
    threadsMap[draftId] = draft;
    const leaf = createThreadLeaf(draftId, draftId);
    return {
      hydrated: true,
      summaries,
      threadsMap,
      grid: {
        threadIds: [draftId],
        focusedThreadId: draftId,
        root: leaf,
        focusedLeafId: leaf.id,
      },
    };
  }

  const targetCached = readCachedThread(initialThreadId);
  if (targetCached) {
    threadsMap[targetCached.id] = targetCached;
    const leaf = createThreadLeaf(targetCached.id, targetCached.id);
    return {
      hydrated: true,
      summaries,
      threadsMap,
      grid: {
        threadIds: [targetCached.id],
        focusedThreadId: targetCached.id,
        root: leaf,
        focusedLeafId: leaf.id,
      },
    };
  }

  return {
    hydrated: false,
    summaries,
    threadsMap,
    grid: { threadIds: [], focusedThreadId: null, root: null, focusedLeafId: null },
  };
}

/**
 * Async mount reconciliation for an embedded workbench ChatView tab:
 * - Blank/ephemeral drafts paint on Frame 0 and never call `load_thread_grid`.
 * - Real thread tabs load strictly their own target thread without leaking global grid panes.
 */
export async function initEmbeddedChatView(params: {
  targetTid: string | null | undefined;
  agentId: string | null | undefined;
  workspaceId: string | null;
  defaultProvider: ChatProvider;
  requestSeq: number;
  switchRequestSeqRef: MutableRefObject<number>;
  isMountedRef: MutableRefObject<boolean>;
  gridThreadIdsRef: MutableRefObject<string[]>;
  threadsMapRef: MutableRefObject<Record<string, ExtendedChatThread>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  setKnownThreadsList: Dispatch<SetStateAction<ExtendedChatThread[]>>;
  setIsLoadingInitial: (next: boolean) => void;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  applySwitchedThread: (
    threadId: string,
    rawThread: ExtendedChatThread,
    opts: { updateLayout: boolean; persistLayout: boolean },
  ) => void;
  loadSummaries: (agentId?: string | null) => Promise<ExtendedChatThread[]>;
}): Promise<void> {
  const {
    targetTid,
    agentId,
    workspaceId,
    defaultProvider,
    requestSeq,
    switchRequestSeqRef,
    isMountedRef,
    gridThreadIdsRef,
    threadsMapRef,
    setThreadsMap,
    setKnownThreadsList,
    setIsLoadingInitial,
    threadWithResolvedBinding,
    applySwitchedThread,
    loadSummaries,
  } = params;

  if (!targetTid || isEphemeralDraftId(targetTid)) {
    const draftId =
      (targetTid && isEphemeralDraftId(targetTid) ? targetTid : null) ??
      gridThreadIdsRef.current.find((id) => isEphemeralDraftId(id)) ??
      createEphemeralDraftId();
    if (!threadsMapRef.current[draftId]) {
      const draftConfig = createDraftConfig(defaultProvider, null, null);
      const freshDraft = threadWithResolvedBinding(
        buildEphemeralDraftThread({
          id: draftId,
          agentId: null,
          workspaceId: workspaceId ?? null,
          draftConfig,
        }),
      );
      threadsMapRef.current = { ...threadsMapRef.current, [draftId]: freshDraft };
      setThreadsMap((prev) => ({ ...prev, [draftId]: freshDraft }));
      applySwitchedThread(draftId, freshDraft, { updateLayout: true, persistLayout: false });
    } else {
      setIsLoadingInitial(false);
    }
    void loadSummaries(agentId)
      .then((summaries) => {
        if (isMountedRef.current) setKnownThreadsList(summaries);
      })
      .catch(() => {});
    return;
  }

  try {
    const [summaries, loaded] = await Promise.all([
      loadSummaries(agentId),
      loadThreadDeduplicated(targetTid, agentId, { tailLimit: DEFAULT_TAIL_LIMIT }),
    ]);
    if (!isMountedRef.current || switchRequestSeqRef.current !== requestSeq) {
      setIsLoadingInitial(false);
      return;
    }
    setKnownThreadsList(summaries);
    if (loaded && loaded.id) {
      applySwitchedThread(targetTid, loaded, { updateLayout: true, persistLayout: false });
    } else {
      setIsLoadingInitial(false);
    }
  } catch (err) {
    console.warn('[ChatView] Embedded thread load notice:', err);
    if (isMountedRef.current) setIsLoadingInitial(false);
  }
}

/**
 * Self-heals any leaf in `gridThreadIds` whose thread entry is missing from `threadsMap`
 * so neither primary nor embedded panes can remain stuck on a loading spinner.
 */
export function useHealMissingGridThreads(params: {
  enabledRef: MutableRefObject<boolean>;
  gridThreadIds: string[];
  threadsMap?: Record<string, ExtendedChatThread>;
  agentId: string | null | undefined;
  workspaceId: string | null;
  defaultProvider: ChatProvider;
  activeSwitchTargetRef: MutableRefObject<string | null>;
  threadsMapRef: MutableRefObject<Record<string, ExtendedChatThread>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  setIsLoadingInitial: (next: boolean) => void;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  ensureThreadLoaded: (threadId: string) => Promise<void>;
}): void {
  const {
    enabledRef,
    gridThreadIds,
    threadsMap,
    agentId,
    workspaceId,
    defaultProvider,
    activeSwitchTargetRef,
    threadsMapRef,
    setThreadsMap,
    setIsLoadingInitial,
    threadWithResolvedBinding,
    ensureThreadLoaded,
  } = params;
  const inFlightMissingRef = useRef<Set<string>>(new Set());
  const missingKey = gridThreadIds
    .filter((tid) => Boolean(tid) && !(threadsMap ? threadsMap[tid] : threadsMapRef.current[tid]))
    .join('|');

  useEffect(() => {
    if (!enabledRef.current || gridThreadIds.length === 0) return;
    const missingDrafts: Record<string, ExtendedChatThread> = {};
    for (const tid of gridThreadIds) {
      if (!tid || (threadsMap ? threadsMap[tid] : threadsMapRef.current[tid])) continue;
      if (isEphemeralDraftId(tid)) {
        const draftConfig = createDraftConfig(
          defaultProvider,
          null,
          null,
          agentId ? { workspaceId: workspaceId ?? null } : undefined,
        );
        missingDrafts[tid] = threadWithResolvedBinding(
          buildEphemeralDraftThread({
            id: tid,
            agentId: agentId ?? null,
            workspaceId: workspaceId ?? null,
            draftConfig,
          }),
        );
        continue;
      }
      if (activeSwitchTargetRef.current === tid || inFlightMissingRef.current.has(tid)) {
        continue;
      }
      inFlightMissingRef.current.add(tid);
      void ensureThreadLoaded(tid).finally(() => {
        inFlightMissingRef.current.delete(tid);
      });
    }
    const draftIds = Object.keys(missingDrafts);
    if (draftIds.length > 0) {
      threadsMapRef.current = { ...threadsMapRef.current, ...missingDrafts };
      setThreadsMap((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of draftIds) {
          if (!next[id]) {
            next[id] = missingDrafts[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setIsLoadingInitial(false);
    }
  }, [gridThreadIds, missingKey, agentId, workspaceId, defaultProvider, ensureThreadLoaded]);
}
