import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import { mergeOrchestratorSelection } from '../driverDeclaration';
import { isEphemeralDraftId } from '../ephemeralDraft';
import {
  applyDraftPatch,
  type ChatConfigPatch,
  type ChatDraftConfig,
} from '../hooks/useChatDraftConfig';
import { toThreadSummary } from '../hooks/useChatGridPersistence';
import { saveSelectedEffort } from '../modelPersistence';
import type {
  ChatMode,
  ChatProvider,
  ExtendedChatThread,
  OrchestratorSelection,
  QueuedRunItem,
} from '../types';
import { mergeThreadConfigUpdate } from './threadCache';

export interface UseThreadConfigParams {
  agentId: string | null | undefined;
  isMountedRef: MutableRefObject<boolean>;
  threadsMap: Record<string, ExtendedChatThread>;
  threadsMapRef: MutableRefObject<Record<string, ExtendedChatThread>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  setKnownThreadsList: Dispatch<SetStateAction<ExtendedChatThread[]>>;
  setDraftConfig: Dispatch<SetStateAction<ChatDraftConfig>>;
  setActiveDropdown: Dispatch<
    SetStateAction<{ threadId: string; type: 'provider' | 'model' | 'mode' } | null>
  >;
  isRunningRef: MutableRefObject<Record<string, boolean>>;
  activePollThreadsRef: MutableRefObject<Map<string, string>>;
  pendingQueuedRunsRef: MutableRefObject<Record<string, QueuedRunItem[] | undefined>>;
  configUpdateSeqRef: MutableRefObject<Record<string, number>>;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  selectThreadConnection: (threadId: string, connectionId: string | null) => Promise<void>;
  reconcileEffortForSelection: (
    provider: ChatProvider,
    modelId: string | null,
    candidateEffort: string | null
  ) => string | null;
  fetchDynamicModels: (provider: ChatProvider, force?: boolean) => Promise<void>;
  ensureDynamicAgents: (provider: ChatProvider) => Promise<void> | void;
  notifyThreadsChanged: () => void;
}

export function useThreadConfig({
  agentId,
  isMountedRef,
  threadsMap,
  threadsMapRef,
  setThreadsMap,
  setKnownThreadsList,
  setDraftConfig,
  setActiveDropdown,
  isRunningRef,
  activePollThreadsRef,
  pendingQueuedRunsRef,
  configUpdateSeqRef,
  threadWithResolvedBinding,
  selectThreadConnection,
  reconcileEffortForSelection,
  fetchDynamicModels,
  ensureDynamicAgents,
  notifyThreadsChanged,
}: UseThreadConfigParams) {
  const handleDraftConfigChange = (patch: ChatConfigPatch) => {
    if (patch.provider) {
      void ensureDynamicAgents(patch.provider);
      void fetchDynamicModels(patch.provider);
    }
    setDraftConfig((prev) => {
      const next = applyDraftPatch(prev, patch);
      if (patch.model !== undefined || patch.provider !== undefined || patch.effort !== undefined) {
        const reconciled = reconcileEffortForSelection(next.provider, next.model, next.effort);
        if (reconciled !== next.effort) {
          saveSelectedEffort(next.provider, next.model, reconciled);
          return { ...next, effort: reconciled };
        }
      }
      return next;
    });
  };

  const handleUpdateConfig = async (
    threadId: string,
    patch: {
      provider?: ChatProvider;
      mode?: ChatMode;
      model?: string | null;
      effort?: string | null;
      orchestrator?: OrchestratorSelection | null;
      plan?: boolean;
      agent?: string | null;
      connectionId?: string | null;
      workspaceId?: string | null;
    }
  ) => {
    const thread = threadsMapRef.current[threadId] ?? threadsMap[threadId];
    if (!thread) return;
    const seq = (configUpdateSeqRef.current[threadId] ?? 0) + 1;
    configUpdateSeqRef.current[threadId] = seq;
    const currentConfig: ChatDraftConfig = {
      provider: thread.provider,
      mode: thread.mode,
      model: thread.model ?? null,
      effort: thread.effort ?? null,
      orchestrator: thread.orchestrator ?? null,
      agent: (thread as any).agent || (thread as any).workMode || null,
    };
    const {
      provider,
      mode,
      model,
      effort: patchedEffort,
      agent,
      orchestrator,
    } = applyDraftPatch(currentConfig, patch);
    const effort =
      patch.model !== undefined || patch.provider !== undefined || patch.effort !== undefined
        ? reconcileEffortForSelection(provider, model, patchedEffort)
        : patchedEffort;
    if (effort !== patchedEffort) {
      saveSelectedEffort(provider, model, effort);
    }
    const providerChanged = provider !== thread.provider;
    const nextOrchestrator =
      patch.orchestrator !== undefined
        ? mergeOrchestratorSelection(thread.orchestrator, patch.orchestrator)
        : orchestrator ?? null;
    const connectionOnly =
      patch.connectionId !== undefined &&
      patch.provider === undefined &&
      patch.mode === undefined &&
      patch.model === undefined &&
      patch.effort === undefined &&
      patch.orchestrator === undefined &&
      patch.plan === undefined &&
      patch.agent === undefined &&
      patch.workspaceId === undefined;

    if (patch.connectionId !== undefined) {
      await selectThreadConnection(threadId, patch.connectionId);
    }
    if (providerChanged) {
      void ensureDynamicAgents(provider);
      void fetchDynamicModels(provider);
      await selectThreadConnection(threadId, null);
    }
    if (connectionOnly) {
      setActiveDropdown(null);
      return;
    }

    if (isEphemeralDraftId(threadId)) {
      const nextWorkspaceId =
        patch.workspaceId !== undefined ? patch.workspaceId : (thread.workspaceId ?? null);
      const nextAgent = agent ?? (thread as { agent?: string | null; workMode?: string | null }).agent ?? (thread as { workMode?: string | null }).workMode ?? null;
      const nextPlan =
        patch.plan !== undefined
          ? patch.plan
          : patch.mode !== undefined
            ? mode === 'readOnly'
            : thread.plan;
      const updatedDraft = threadWithResolvedBinding({
        ...thread,
        provider,
        mode,
        model,
        effort: effort ?? null,
        orchestrator: nextOrchestrator,
        plan: nextPlan,
        agent: nextAgent,
        workspaceId: nextWorkspaceId,
        updatedAtUnixMs: Date.now(),
      });
      threadsMapRef.current = {
        ...threadsMapRef.current,
        [threadId]: updatedDraft,
      };
      setThreadsMap((prev) => ({
        ...prev,
        [threadId]: updatedDraft,
      }));
      setDraftConfig({
        provider,
        mode,
        model,
        effort: effort ?? null,
        orchestrator: nextOrchestrator,
        agent: nextAgent,
        plan: nextPlan,
      });
      if (patch.workspaceId !== undefined) {
        window.dispatchEvent(
          new CustomEvent('kite:thread-workspace-assigned', {
            detail: { threadId, workspaceId: nextWorkspaceId },
          })
        );
      }
      void fetchDynamicModels(provider);
      void ensureDynamicAgents(provider);
      if (isMountedRef.current) setActiveDropdown(null);
      return;
    }

    const shouldSendOrchestrator =
      patch.orchestrator !== undefined || thread.orchestrator !== undefined || providerChanged;

    try {
      let updated = await invokeCommand<ExtendedChatThread>('update_chat_configuration', {
        threadId,
        provider,
        mode,
        model,
        effort: effort ?? null,
        ...(shouldSendOrchestrator ? { orchestrator: nextOrchestrator } : {}),
        plan: patch.plan !== undefined ? patch.plan : thread.plan,
        agent: agent ?? (thread as any).agent ?? (thread as any).workMode,
        providerOptions: effort ? [{ id: 'effort', value: effort }] : [],
        workspaceId: patch.workspaceId !== undefined ? patch.workspaceId : (thread.workspaceId ?? null),
      });
      if (agentId && (patch.provider !== undefined || patch.model !== undefined)) {
        updated = await invokeCommand<ExtendedChatThread>('set_agent_chat_model', {
          agentId,
          threadId,
          expectedRevision: updated.revision || thread.revision,
          provider,
          model: model ?? null,
        });
      }
      if (agentId && patch.mode !== undefined) {
        updated = await invokeCommand<ExtendedChatThread>('set_agent_chat_plan', {
          agentId,
          threadId,
          expectedRevision: updated.revision || thread.revision,
          plan: mode === 'readOnly',
        });
      }
      if (!isMountedRef.current || configUpdateSeqRef.current[threadId] !== seq) return;
      const resolvedBackendEffort =
        updated.effort !== undefined ? updated.effort : (effort ?? null);
      if (updated.effort !== undefined && updated.effort !== effort) {
        saveSelectedEffort(provider, model, updated.effort);
      }
      const resolvedBackendOrchestrator =
        updated.orchestrator !== undefined ? updated.orchestrator : nextOrchestrator;
      const mergedThread = threadWithResolvedBinding({
        ...updated,
        effort: resolvedBackendEffort,
        ...(resolvedBackendOrchestrator !== undefined
          ? { orchestrator: resolvedBackendOrchestrator }
          : {}),
      });
      const pendingQueue = pendingQueuedRunsRef.current[threadId];
      const currentSnapshot = threadsMapRef.current[threadId];
      const nextThread = mergeThreadConfigUpdate(
        currentSnapshot,
        mergedThread,
        pendingQueue,
        Boolean(
          currentSnapshot &&
            (currentSnapshot.status === 'running' ||
              isRunningRef.current[threadId] ||
              activePollThreadsRef.current.has(threadId))
        )
      );
      if (currentSnapshot) {
        threadsMapRef.current = {
          ...threadsMapRef.current,
          [threadId]: nextThread,
        };
      }
      setThreadsMap((prev) => {
        const cur = prev[threadId];
        const isLiveTurn = Boolean(
          cur &&
            (cur.status === 'running' ||
              isRunningRef.current[threadId] ||
              activePollThreadsRef.current.has(threadId))
        );
        return {
          ...prev,
          [threadId]: mergeThreadConfigUpdate(
            cur,
            mergedThread,
            pendingQueuedRunsRef.current[threadId],
            isLiveTurn
          ),
        };
      });
      const summaryNext = toThreadSummary(nextThread);
      setKnownThreadsList((prev) => prev.map((t) => (t.id === threadId ? summaryNext : t)));
      notifyThreadsChanged();
      if (patch.workspaceId !== undefined) {
        window.dispatchEvent(
          new CustomEvent('kite:thread-workspace-assigned', {
            detail: { threadId, workspaceId: mergedThread.workspaceId ?? null },
          })
        );
      }

      void fetchDynamicModels(provider);
      void ensureDynamicAgents(provider);
    } catch (err) {
      console.error('[ChatView] update_chat_configuration error:', err);
    } finally {
      if (isMountedRef.current) setActiveDropdown(null);
    }
  };

  return {
    handleDraftConfigChange,
    handleUpdateConfig,
  };
}
