import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  COMPACTION_SETTINGS_CHANGED_EVENT,
  computeAutoCompactThresholdTokens,
  getCachedCompactionSettings,
  getCompactionSettings,
  type CompactionSettings,
} from '../../../../lib/ipc/compactionSettings';
import {
  fetchSessionContextStats,
  type SessionContextStats,
} from '../../../../lib/ipc/sessionContext';
import type { ChatItem, ContextUsageFacts, ProviderSlashCommand } from '../../../../types';
import { StatusBarContextRing } from '../../../status-bar/StatusBarContextRing';
import {
  buildThreadContextSnapshot,
  resolveModelContextWindow,
} from '../contextUsageModel';
import { resolveCompactionCapability } from '../threadInteraction';

const CONTEXT_MONITOR_EVENT = 'kite:context-monitor-updated';
const REFRESH_DEBOUNCE_MS = 450;

export interface ComposerContextRingProps {
  threadId: string;
  provider: string;
  model?: string | null;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    contextWindowTokens?: number;
  } | null;
  contextWindowTokens?: number | null;
  threadContextUsage?: ContextUsageFacts | null;
  compactionCheckpoint?: Record<string, unknown> | null;
  items?: ChatItem[];
  availableCommands?: ProviderSlashCommand[];
  running: boolean;
  freshContextArmed?: boolean;
  onCompact?: () => void;
  onFreshContext?: () => void;
}

export const ComposerContextRing: React.FC<ComposerContextRingProps> = ({
  threadId,
  provider,
  model = null,
  usage = null,
  contextWindowTokens = null,
  threadContextUsage = null,
  compactionCheckpoint = null,
  items = [],
  availableCommands = [],
  running,
  freshContextArmed = false,
  onCompact,
  onFreshContext,
}) => {
  const [sessionStats, setSessionStats] = useState<SessionContextStats | null>(null);
  const [compactionSettings, setCompactionSettings] = useState<CompactionSettings>(() =>
    getCachedCompactionSettings()
  );
  const prevRunningRef = useRef<boolean>(running);
  const activeThreadRef = useRef<string>(threadId);
  const debounceTimerRef = useRef<number | null>(null);

  activeThreadRef.current = threadId;

  useEffect(() => {
    let alive = true;
    void getCompactionSettings().then((resolved) => {
      if (alive) setCompactionSettings(resolved);
    });
    const onSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent<CompactionSettings>).detail;
      if (detail) {
        setCompactionSettings(detail);
      } else {
        void getCompactionSettings().then((resolved) => {
          if (alive) setCompactionSettings(resolved);
        });
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(COMPACTION_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    }
    return () => {
      alive = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(COMPACTION_SETTINGS_CHANGED_EVENT, onSettingsChanged);
      }
    };
  }, []);

  const loadStats = useCallback(async (targetId: string) => {
    const cleanId = targetId.trim();
    if (!cleanId) {
      setSessionStats(null);
      return;
    }
    const next = await fetchSessionContextStats(cleanId);
    if (activeThreadRef.current === cleanId) {
      setSessionStats(next);
    }
  }, []);

  useEffect(() => {
    setSessionStats(null);
    void loadStats(threadId);
  }, [threadId, loadStats]);

  // Refresh strictly after a turn finishes (running true -> false).
  useEffect(() => {
    if (prevRunningRef.current && !running) {
      void loadStats(threadId);
    }
    prevRunningRef.current = running;
  }, [running, threadId, loadStats]);

  // Refresh on debounced kite-ctx monitor updates bridged onto window by useAppGlobalEvents.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onLiveUpdate = () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void loadStats(activeThreadRef.current);
      }, REFRESH_DEBOUNCE_MS);
    };
    window.addEventListener(CONTEXT_MONITOR_EVENT, onLiveUpdate);
    return () => {
      window.removeEventListener(CONTEXT_MONITOR_EVENT, onLiveUpdate);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [loadStats]);

  const effectiveWindowHint = useMemo(() => {
    const factWin = threadContextUsage?.window?.tokens ?? 0;
    const usageWin = usage?.contextWindowTokens ?? 0;
    const threadWin = contextWindowTokens ?? 0;
    if (factWin > 0) return factWin;
    if (usageWin > 0) return usageWin;
    if (threadWin > 0) return threadWin;
    return resolveModelContextWindow(provider, model);
  }, [threadContextUsage?.window?.tokens, usage?.contextWindowTokens, contextWindowTokens, provider, model]);

  const configuredAutoCompactAt = useMemo(
    () => computeAutoCompactThresholdTokens(effectiveWindowHint, compactionSettings),
    [effectiveWindowHint, compactionSettings]
  );

  const parsedCheckpoint = useMemo(() => {
    if (!compactionCheckpoint || typeof compactionCheckpoint !== 'object') return null;
    const rec = compactionCheckpoint as Record<string, unknown>;
    return {
      tokensAfter: typeof rec.tokensAfter === 'number' ? rec.tokensAfter : null,
      createdAtUnixMs: typeof rec.createdAtUnixMs === 'number' ? rec.createdAtUnixMs : null,
    };
  }, [compactionCheckpoint]);

  const snapshot = useMemo(
    () =>
      buildThreadContextSnapshot({
        provider,
        model,
        usage,
        contextWindowTokens,
        contextUsage: threadContextUsage,
        compactionCheckpoint: parsedCheckpoint,
        autoCompactAtTokens: configuredAutoCompactAt,
        items,
        sessionStats,
      }),
    [
      provider,
      model,
      usage,
      contextWindowTokens,
      threadContextUsage,
      parsedCheckpoint,
      configuredAutoCompactAt,
      items,
      sessionStats,
    ]
  );

  const isCompacting = useMemo(
    () =>
      items.some(
        (item) =>
          item.kind === 'compaction' &&
          (item.streaming || item.compaction?.state === 'running')
      ),
    [items]
  );

  const postCompaction = useMemo(
    () =>
      !snapshot.known &&
      threadContextUsage?.used?.kind === 'unknown' &&
      items.some((item) => item.kind === 'compaction'),
    [snapshot.known, threadContextUsage?.used?.kind, items]
  );

  const compaction = useMemo(
    () => resolveCompactionCapability(provider, availableCommands),
    [provider, availableCommands]
  );

  const handleOpenChange = useCallback(
    (isOpen: boolean) => {
      if (isOpen) {
        void loadStats(threadId);
      }
    },
    [threadId, loadStats]
  );

  return (
    <StatusBarContextRing
      size="composer"
      placement="top"
      known={snapshot.known}
      showWhenUnknown
      postCompaction={postCompaction}
      usedTokens={snapshot.usedTokens}
      usedTokensExact={snapshot.usedTokensExact}
      contextWindowTokens={snapshot.windowTokens}
      windowTokensExact={snapshot.windowTokensExact}
      percentageUnclamped={snapshot.percentageUnclamped}
      critical={snapshot.critical}
      estimated={snapshot.estimated}
      rows={snapshot.rows}
      breakdown={snapshot.breakdown}
      autoCompactAtTokens={snapshot.autoCompactAtTokens}
      savedTokens={snapshot.breakdown.sessionSavedTokens}
      foldCount={snapshot.breakdown.foldCount}
      source={snapshot.source}
      windowSource={snapshot.windowSource}
      cachedTokens={snapshot.cachedInputTokens}
      cacheHitPct={snapshot.sessionCacheHitPct}
      hasSessionCtxData={snapshot.hasSessionCtxData}
      breakdownEstimated={snapshot.breakdownEstimated}
      compactSupported={compaction.supported && Boolean(onCompact)}
      compactionMode={compaction.mode}
      isCompacting={isCompacting}
      compactLabel={compaction.command ?? undefined}
      onCompact={onCompact}
      onFreshContext={onFreshContext}
      freshContextArmed={freshContextArmed}
      onOpenChange={handleOpenChange}
    />
  );
};

export default ComposerContextRing;
