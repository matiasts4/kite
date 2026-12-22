import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { renameChatThread } from '../../../../lib/ipc';
import { translate, useMessages } from '../../../../lib/i18n';
import { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';
import { runOperatorTurn } from '../../../../lib/operator';
import { loadOperatorConfig, saveOperatorConfig } from '../../../../lib/operator/operatorConfig';
import { subscribeTrace } from '../../../../lib/operator/trace/trace';
import { clampVoicePlaybackSpeed } from '../../../../lib/operator/voice/callResilience';
import { ensureVoiceSessionPrewarmHook } from '../../../../lib/operator/voice/sessionPrewarm';
import {
  ensureVoiceCallReceiptsHook,
  listVoiceCallReceipts,
  type VoiceCallReceipt,
} from '../../../../lib/operator/voice/voiceCallReceipts';
import {
  useVoiceSession,
  voiceSessionStore,
  type VoiceTurnRecord,
} from '../../../../lib/operator/voice/voiceSessionStore';
import { isDefaultDraftTitle, isEphemeralDraftId } from '../../chat/ephemeralDraft';
import { dedupeSubagentRuns } from '../../chat/SubagentActivityCard';
import type { ExtendedChatThread } from '../../chat/types';
import {
  buildVoiceSessionBoundaryItem,
  extractSeededThreadMessages,
  flushPendingVoiceTranscriptTail,
  liveVoiceStageItem,
  mergeTimeline,
  projectUnmatchedVoiceSubagentRuns,
  syncCompletedVoiceTurnsToThread,
  voiceTurnsToChatItems,
} from '../../chat/voiceTranscript';

export interface UseAgentVoiceTimelineParams {
  agentId: string;
  agentName: string;
  effectiveThreadId: string;
  effectiveWsId?: string | null;
  activeThread: ExtendedChatThread | null;
  activeItems: ExtendedChatThread['items'];
  running: boolean;
  onNew: () => void | Promise<string | null | void>;
  onEnsurePersistedThread?: (threadId: string) => Promise<string | null>;
}

export function useAgentVoiceTimeline({
  agentId,
  agentName,
  effectiveThreadId,
  effectiveWsId,
  activeThread,
  activeItems,
  running,
  onNew,
  onEnsurePersistedThread,
}: UseAgentVoiceTimelineParams) {
  const { t } = useMessages(agentShellHubMessages);
  const voice = useVoiceSession();
  const [voiceTurns, setVoiceTurns] = useState<VoiceTurnRecord[]>(() =>
    voice.getThreadVoiceTurns(effectiveThreadId),
  );
  const [voiceSessionEndedAt, setVoiceSessionEndedAt] = useState<number | undefined>(undefined);
  const [latestThreadReceipt, setLatestThreadReceipt] = useState<VoiceCallReceipt | null>(null);
  const [liveVoiceTurn, setLiveVoiceTurn] = useState<{
    turnId: string;
    stage: string;
    detail?: string;
  } | null>(null);
  const syncedVoiceTurnIdsRef = useRef<Map<string, string>>(new Map());
  const activeItemsRef = useRef(activeItems);
  activeItemsRef.current = activeItems;

  const seededTextMessages = useMemo(
    () => extractSeededThreadMessages(activeItems),
    [activeItems],
  );
  const seededTextSignature = useMemo(
    () => seededTextMessages.map((m) => `${m.role}:${m.content}`).join('\u0000'),
    [seededTextMessages],
  );

  useEffect(() => {
    if (!activeThread?.id || activeThread.id === 'draft') return;
    voiceSessionStore.seedThreadTextHistory(activeThread.id, seededTextMessages);
  }, [activeThread?.id, seededTextSignature, seededTextMessages]);

  const syncCompletedVoiceTurns = useCallback(
    (
      targetThreadId: string,
      turns: VoiceTurnRecord[],
      existingItems: ExtendedChatThread['items'],
    ) => {
      syncCompletedVoiceTurnsToThread(
        targetThreadId,
        turns,
        existingItems,
        syncedVoiceTurnIdsRef.current,
      );
    },
    [],
  );

  useEffect(() => {
    syncCompletedVoiceTurns(effectiveThreadId, voiceTurns, activeItems);
  }, [effectiveThreadId, voiceTurns, activeItems, syncCompletedVoiceTurns]);

  useEffect(() => {
    setVoiceSessionEndedAt(undefined);
  }, [effectiveThreadId]);

  useEffect(() => {
    return voiceSessionStore.onSessionEnded(({ threadId: endedThreadId, turns, interimTranscript }) => {
      if (endedThreadId !== effectiveThreadId) return;
      setVoiceSessionEndedAt(Date.now());
      const flushed = flushPendingVoiceTranscriptTail(
        interimTranscript ?? voiceSessionStore.getSnapshot().interimTranscript ?? '',
        effectiveThreadId,
        turns,
      );
      if (flushed) {
        voiceSessionStore.addThreadVoiceTurn(effectiveThreadId, flushed);
      }
      const allTurns = flushed ? [...turns, flushed] : turns;
      syncCompletedVoiceTurns(effectiveThreadId, allTurns, activeItemsRef.current);
    });
  }, [effectiveThreadId, syncCompletedVoiceTurns]);

  const [voicePlaybackSpeed, setVoicePlaybackSpeed] = useState<number>(() =>
    clampVoicePlaybackSpeed(loadOperatorConfig().ttsRate || 1),
  );

  useEffect(() => {
    ensureVoiceCallReceiptsHook();
    ensureVoiceSessionPrewarmHook();
  }, []);

  useEffect(() => {
    const syncRate = () => {
      setVoicePlaybackSpeed(clampVoicePlaybackSpeed(loadOperatorConfig().ttsRate || 1));
    };
    window.addEventListener('kite:operator-config-updated', syncRate);
    return () => window.removeEventListener('kite:operator-config-updated', syncRate);
  }, []);

  const handleVoiceSpeedChange = useCallback((speed: number) => {
    const next = clampVoicePlaybackSpeed(speed);
    setVoicePlaybackSpeed(next);
    saveOperatorConfig({ ttsRate: next });
  }, []);

  useEffect(() => {
    let active = true;
    void listVoiceCallReceipts(15)
      .then((list) => {
        if (active) setLatestThreadReceipt(list.find((item) => item.boundThreadId === effectiveThreadId) ?? null);
      })
      .catch((err) => console.warn('[AgentChatShell] Failed to load thread voice receipt:', err));
    const handleUpdated = (ev: Event) => {
      const custom = ev as CustomEvent<VoiceCallReceipt>;
      if (custom.detail?.boundThreadId === effectiveThreadId) setLatestThreadReceipt(custom.detail);
    };
    window.addEventListener('kite:voice-receipt-updated', handleUpdated);
    return () => {
      active = false;
      window.removeEventListener('kite:voice-receipt-updated', handleUpdated);
    };
  }, [effectiveThreadId, voiceSessionEndedAt]);

  useEffect(() => {
    const vs = voiceSessionStore.getSnapshot();
    const canClaimThreadSurface =
      vs.boundThreadId === effectiveThreadId ||
      (!vs.boundThreadId && !vs.directorMode);
    if (
      (vs.phase === 'active' || vs.phase === 'starting') &&
      canClaimThreadSurface
    ) {
      voiceSessionStore.setActiveSurface('thread');
    }
    return () => {
      const latest = voiceSessionStore.getSnapshot();
      if (
        (latest.phase === 'active' || latest.phase === 'starting') &&
        latest.boundThreadId === effectiveThreadId
      ) {
        voiceSessionStore.setActiveSurface('orb');
      }
    };
  }, [effectiveThreadId, voice.phase, voice.boundThreadId, voice.directorMode]);

  useEffect(() => {
    setVoiceTurns(voice.getThreadVoiceTurns(effectiveThreadId));
  }, [effectiveThreadId, voice.phase, voice.turnsVersion]);

  useEffect(() => {
    return subscribeTrace((event) => {
      const isBound = voice.boundThreadId
        ? voice.boundThreadId === effectiveThreadId
        : voice.activeSurface === 'thread';
      if (!isBound) return;

      if (event.ev === 'turn.start') {
        if (isEphemeralDraftId(effectiveThreadId) && onEnsurePersistedThread) {
          const draftId = effectiveThreadId;
          const shouldApplyDefaultVoiceTitle = isDefaultDraftTitle(activeThread?.title);
          void onEnsurePersistedThread(draftId).then((persistedId) => {
            if (persistedId && persistedId !== draftId) {
              voiceSessionStore.rebindThread(draftId, persistedId);
              if (shouldApplyDefaultVoiceTitle) {
                void renameChatThread(
                  persistedId,
                  translate(agentShellHubMessages, 'voiceSessionTitle'),
                  'provisional',
                )
                  .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
                  .catch((err) => console.warn('[AgentChatShell] Voice rename failed:', err));
              }
            }
          });
        }
        setLiveVoiceTurn({
          turnId: event.turnId,
          stage: 'planning',
          detail: translate(agentShellHubMessages, 'voicePlanningActions'),
        });
      } else if (event.ev === 'plan.created') {
        const detail = (event as any).chatReachKind === 'read'
          ? translate(agentShellHubMessages, 'voiceReadingPrevious')
          : (event as any).chatReachKind === 'index'
          ? translate(agentShellHubMessages, 'voiceCheckingIndex')
          : translate(agentShellHubMessages, 'voicePlanningWith', {
              provider:
                (event as any).provider ||
                translate(agentShellHubMessages, 'voiceAssistantFallback'),
            });
        setLiveVoiceTurn((prev) => (prev ? { ...prev, stage: 'planning', detail } : null));
      } else if (event.ev === 'action.start') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'executing',
                detail: translate(agentShellHubMessages, 'voiceExecutingAction', {
                  action: (event as any).type,
                }),
              }
            : null,
        );
      } else if (event.ev === 'action.verify') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'verifying',
                detail: translate(agentShellHubMessages, 'voiceVerifyingReceipt'),
              }
            : null,
        );
      } else if (event.ev === 'tts.speak') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'speaking',
                detail: translate(agentShellHubMessages, 'voiceSynthesizing'),
              }
            : null,
        );
      } else if (event.ev === 'turn.end') {
        setLiveVoiceTurn(null);
        setVoiceTurns(voice.getThreadVoiceTurns(effectiveThreadId));
      }
    });
  }, [effectiveThreadId, voice.boundThreadId, voice.activeSurface, onEnsurePersistedThread, activeThread?.title, voice]);

  const handleSendVoiceTurn = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      let targetThreadId = effectiveThreadId;
      if (isEphemeralDraftId(targetThreadId) && onEnsurePersistedThread) {
        const persistedId = await onEnsurePersistedThread(targetThreadId);
        if (!persistedId) return;
        voiceSessionStore.rebindThread(targetThreadId, persistedId);
        targetThreadId = persistedId;
      }
      try {
        setLiveVoiceTurn({
          turnId: `turn-${Date.now()}`,
          stage: 'planning',
          detail: translate(agentShellHubMessages, 'voiceThinking'),
        });
        if (voiceSessionStore.hasTextTurnExecutor()) {
          await voiceSessionStore.submitTextTurn(clean, targetThreadId, effectiveWsId ?? undefined);
          return;
        }
        const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const startedAt = Date.now();
        voiceSessionStore.addThreadVoiceTurn(targetThreadId, {
          turnId,
          userPrompt: clean,
          source: 'texto',
          createdAt: startedAt,
        });
        const res = await runOperatorTurn(clean, {
          turnId,
          workspaceId: effectiveWsId ?? undefined,
          mode: 'thread',
          source: 'texto',
          ttsEnabled: !voice.speakerMuted,
          muted: voice.speakerMuted,
          history: voiceSessionStore.getConversationHistory(targetThreadId),
        });
        if (res) {
          voiceSessionStore.addThreadVoiceTurn(targetThreadId, {
            turnId: res.turnId,
            userPrompt: clean,
            source: 'texto',
            strategy: res.strategy,
            providerId: res.providerId,
            durationMs: res.durationMs,
            overallSuccess: res.overallSuccess,
            receipts: res.receipts,
            reply: res.reply,
            createdAt: startedAt,
            completedAt: Math.max(startedAt + 1, Date.now()),
          });
        }
      } catch (err) {
        console.warn('[AgentChatShell] Failed to execute voice turn:', err);
      } finally {
        setLiveVoiceTurn(null);
      }
    },
    [effectiveThreadId, effectiveWsId, voice.speakerMuted, onEnsurePersistedThread],
  );

  const isVoiceActiveOnAgent =
    (voice.phase === 'active' || voice.phase === 'starting') &&
    (voice.boundThreadId === effectiveThreadId ||
      (voice.activeSurface === 'thread' && !voice.boundThreadId && !voice.directorMode));

  const voiceHeroState: 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'muted' = voice.micMuted
    ? 'muted'
    : voice.isSpeaking || voice.activeTurnStage === 'speaking'
    ? 'speaking'
    : voice.activeTurnStage === 'planning' ||
      voice.activeTurnStage === 'executing' ||
      voice.activeTurnStage === 'verifying'
    ? 'thinking'
    : voice.isTranscribing
    ? 'transcribing'
    : 'listening';

  const voiceEyebrowLabel =
    voiceHeroState === 'muted'
      ? t('voiceEyebrowMuted')
      : voiceHeroState === 'speaking'
      ? t('voiceEyebrowSpeaking')
      : voiceHeroState === 'thinking'
      ? t('voiceEyebrowThinking', { name: agentName.toUpperCase() })
      : voiceHeroState === 'transcribing'
      ? t('voiceEyebrowTranscribing')
      : t('voiceEyebrowListening', { name: agentName.toUpperCase() });

  const timelineItems = useMemo(() => {
    const projected = voiceTurnsToChatItems(voiceTurns, {
      includeSessionSummary: !isVoiceActiveOnAgent && voiceTurns.length > 0 && !latestThreadReceipt,
      sessionEndedAt: voiceSessionEndedAt,
    });
    if (voiceTurns.length > 0) {
      const firstAt = voiceTurns.reduce(
        (min, turn) => (turn.createdAt > 0 ? Math.min(min, turn.createdAt) : min),
        Number.POSITIVE_INFINITY,
      );
      const startTs = Number.isFinite(firstAt) ? Math.max(1, firstAt - 1) : 1;
      projected.unshift(buildVoiceSessionBoundaryItem(effectiveThreadId, 'started', startTs));
      if (!isVoiceActiveOnAgent) {
        const lastTurn = voiceTurns[voiceTurns.length - 1];
        const endTs = voiceSessionEndedAt ?? lastTurn?.completedAt ?? lastTurn?.createdAt ?? Date.now();
        const durationMs = Number.isFinite(firstAt) && endTs > firstAt ? endTs - firstAt : undefined;
        const summaryIdx = projected.findIndex((item) => item.id === 'voice-session-summary');
        const endItem = buildVoiceSessionBoundaryItem(effectiveThreadId, 'ended', endTs + 1, durationMs);
        if (summaryIdx >= 0) {
          projected.splice(summaryIdx, 0, endItem);
        } else {
          projected.push(endItem);
        }
      }
    }
    const merged = mergeTimeline(activeItems, projected);
    const withVoiceRuns =
      isVoiceActiveOnAgent || voiceTurns.length > 0
        ? projectUnmatchedVoiceSubagentRuns(
            merged,
            dedupeSubagentRuns(activeThread?.subagentRuns),
            activeItems,
          )
        : merged;
    return liveVoiceTurn ? [...withVoiceRuns, liveVoiceStageItem(liveVoiceTurn)] : withVoiceRuns;
  }, [
    activeItems,
    activeThread?.subagentRuns,
    isVoiceActiveOnAgent,
    voiceTurns,
    liveVoiceTurn,
    voiceSessionEndedAt,
    effectiveThreadId,
    latestThreadReceipt,
  ]);

  const startVoiceMode = useCallback(async () => {
    const isBlank = Boolean(activeThread?.id) && activeItems.length === 0 && voiceTurns.length === 0 && !running;
    if (isBlank && activeThread?.id) {
      let targetId = activeThread.id;
      if ((targetId === 'draft' || isEphemeralDraftId(targetId)) && onEnsurePersistedThread) {
        try {
          const persistedId = await onEnsurePersistedThread(targetId);
          if (persistedId) targetId = persistedId;
        } catch (err) {
          console.warn('[AgentChatShell] Could not persist draft voice thread:', err);
        }
      }
      voiceSessionStore.startSession(targetId, 'thread', { agentId, agentName });
      return;
    }
    let targetId: string | null = activeThread?.id || 'draft';
    try {
      const created = await onNew();
      if (typeof created === 'string' && created) targetId = created;
    } catch (err) {
      console.warn('[AgentChatShell] Could not open a new voice thread:', err);
    }
    if (targetId && (targetId === 'draft' || isEphemeralDraftId(targetId)) && onEnsurePersistedThread) {
      try {
        const persistedId = await onEnsurePersistedThread(targetId);
        if (persistedId) targetId = persistedId;
      } catch (err) {
        console.warn('[AgentChatShell] Could not persist new voice thread:', err);
      }
    }
    voiceSessionStore.startSession(targetId, 'thread', { agentId, agentName });
    if (targetId && targetId !== 'draft' && targetId !== activeThread?.id && !isEphemeralDraftId(targetId)) {
      void renameChatThread(targetId, translate(agentShellHubMessages, 'voiceSessionTitle'), 'provisional')
        .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
        .catch((err) => console.warn('[AgentChatShell] Voice rename failed:', err));
    }
  }, [activeThread?.id, activeItems.length, voiceTurns.length, running, onNew, onEnsurePersistedThread, agentId, agentName]);

  return {
    voice,
    voiceTurns,
    latestThreadReceipt,
    liveVoiceTurn,
    voicePlaybackSpeed,
    handleVoiceSpeedChange,
    handleSendVoiceTurn,
    isVoiceActiveOnAgent,
    voiceHeroState,
    voiceEyebrowLabel,
    timelineItems,
    startVoiceMode,
  };
}
