import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatItem } from '../../../types';
import type { EarlierTurnIndexEntry } from './types';
import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n/core';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import { activityTraceLabel, summarizeWorkBurst } from './activityPresentation';
import {
  isHeartbeatOkText,
  isInternalCompactionItem,
  isInternalDispatchItem,
  resolveSyntheticBackgroundPromptMeta,
  visibleAssistantText,
} from './chatItemHelpers';
import { expandCitations } from './citationChip';
import { summarizeBrowserContextInText } from './browserContextChip';

export interface ThreadTurnEntry {
  userItemId: string;
  index: number;
  promptTitle: string;
  assistantPreview: string;
  createdAtUnixMs: number;
  timeLabel: string;
}

function stripMarkdown(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[#>*+-]+\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatTurnTimestamp(
  unixMs: number | null | undefined,
  locale: AppLocale = getAppLocale(),
): string {
  if (!unixMs || !Number.isFinite(unixMs) || unixMs < 86_400_000) return '';
  try {
    const raw = new Date(unixMs).toLocaleTimeString(locale === 'es' ? 'es' : 'en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
    return raw
      .replace(/\bAM\b/i, 'a.m.')
      .replace(/\bPM\b/i, 'p.m.');
  } catch {
    return '';
  }
}

interface CachedSettledTurn {
  userItem: ChatItem;
  userText: string;
  sliceLen: number;
  lastItem: ChatItem | undefined;
  lastText: string | undefined;
  lastStatus: string | null | undefined;
  runningFlag: boolean;
  locale: AppLocale;
  entry: ThreadTurnEntry;
}

const MAX_TURN_CACHE_THREADS = 12;
const MAX_CACHED_SETTLED_TURNS_PER_THREAD = 512;
const DEFAULT_TURN_CACHE_BUCKET = '__default__';
const settledTurnCacheByThread = new Map<string, Map<string, CachedSettledTurn>>();

function getSettledTurnBucket(threadId?: string): Map<string, CachedSettledTurn> {
  const key = threadId && threadId.trim().length > 0 ? threadId : DEFAULT_TURN_CACHE_BUCKET;
  let bucket = settledTurnCacheByThread.get(key);
  if (bucket) {
    settledTurnCacheByThread.delete(key);
    settledTurnCacheByThread.set(key, bucket);
    return bucket;
  }
  if (settledTurnCacheByThread.size >= MAX_TURN_CACHE_THREADS) {
    const oldestKey = settledTurnCacheByThread.keys().next().value;
    if (oldestKey !== undefined) {
      settledTurnCacheByThread.delete(oldestKey);
    }
  }
  bucket = new Map<string, CachedSettledTurn>();
  settledTurnCacheByThread.set(key, bucket);
  return bucket;
}

export function buildThreadTurns(
  items: ChatItem[],
  running = false,
  locale: AppLocale = getAppLocale(),
  threadId?: string,
): ThreadTurnEntry[] {
  const settledTurnCache = getSettledTurnBucket(threadId);
  if (settledTurnCache.size > MAX_CACHED_SETTLED_TURNS_PER_THREAD) {
    settledTurnCache.clear();
  }
  const userIndices: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (
      item &&
      item.kind === 'user' &&
      !isInternalDispatchItem(item) &&
      !isInternalCompactionItem(item)
    ) {
      userIndices.push(i);
    }
  }
  const humanTurnCount = userIndices.length;
  const turns: ThreadTurnEntry[] = [];
  for (let tIdx = 0; tIdx < humanTurnCount; tIdx += 1) {
    const i = userIndices[tIdx]!;
    const endIdx = tIdx + 1 < humanTurnCount ? userIndices[tIdx + 1]! : items.length;
    const item = items[i]!;
    const isLastTurn = tIdx === humanTurnCount - 1;
    const turnRunning = isLastTurn && running;
    const sliceLen = endIdx - i;
    const lastItem = endIdx > i + 1 ? items[endIdx - 1] : undefined;
    const cached = settledTurnCache.get(item.id);
    if (
      cached &&
      cached.locale === locale &&
      cached.userItem === item &&
      cached.userText === (item.text || '') &&
      cached.sliceLen === sliceLen &&
      cached.lastItem === lastItem &&
      cached.lastText === lastItem?.text &&
      cached.lastStatus === lastItem?.status &&
      cached.runningFlag === turnRunning
    ) {
      turns.push(
        cached.entry.index === tIdx ? cached.entry : { ...cached.entry, index: tIdx }
      );
      continue;
    }

    const t = (key: keyof typeof chatComposerToolsMessages.en) =>
      translate(chatComposerToolsMessages, key, undefined, locale);

    const syntheticPrompt = resolveSyntheticBackgroundPromptMeta(item);
    const rawPrompt = syntheticPrompt
      ? syntheticPrompt.summary ||
        (syntheticPrompt.kind === 'learning-review'
          ? t('learningReviewFallback')
          : t('routinePromptFallback'))
      : stripMarkdown(summarizeBrowserContextInText(expandCitations(item.text || '')));
    const promptTitle = rawPrompt || (item.attachments?.length ? t('attachedFilesFallback') : t('messageFallback'));

    const assistantParts: string[] = [];
    const workItems: ChatItem[] = [];
    for (let j = i + 1; j < endIdx; j += 1) {
      const next = items[j];
      if (!next) continue;
      if (next.kind === 'assistant') {
        const visible = visibleAssistantText(next.text ?? '').trim();
        if (visible) assistantParts.push(visible);
      } else if (next.kind === 'tool' || next.kind === 'command' || next.kind === 'reasoning') {
        workItems.push(next);
      }
    }

    const rawJoinedAssistant = assistantParts.join(' ');
    const joinedAssistant = stripMarkdown(rawJoinedAssistant);
    let assistantPreview =
      !turnRunning && isHeartbeatOkText(rawJoinedAssistant)
        ? t('heartbeatQuietPreview')
        : joinedAssistant;
    if (!assistantPreview) {
      if (workItems.length > 0) {
        const lastWork = workItems[workItems.length - 1];
        assistantPreview =
          summarizeWorkBurst(workItems) ||
          (lastWork ? activityTraceLabel(lastWork) : '') ||
          (turnRunning ? t('workingEllipsis') : t('completedActions'));
      } else {
        assistantPreview = turnRunning ? t('workingEllipsis') : t('noResponseYet');
      }
    }

    const entry: ThreadTurnEntry = {
      userItemId: item.id,
      index: tIdx,
      promptTitle,
      assistantPreview,
      createdAtUnixMs: item.createdAtUnixMs ?? 0,
      timeLabel: formatTurnTimestamp(item.createdAtUnixMs, locale),
    };
    settledTurnCache.set(item.id, {
      userItem: item,
      userText: item.text || '',
      sliceLen,
      lastItem,
      lastText: lastItem?.text,
      lastStatus: lastItem?.status,
      runningFlag: turnRunning,
      locale,
      entry,
    });
    turns.push(entry);
  }
  return turns;
}

function buildEarlierTurnEntry(
  raw: EarlierTurnIndexEntry,
  index: number,
  locale: AppLocale,
): ThreadTurnEntry {
  const t = (key: keyof typeof chatComposerToolsMessages.en) =>
    translate(chatComposerToolsMessages, key, undefined, locale);

  const syntheticPrompt = resolveSyntheticBackgroundPromptMeta({
    id: raw.userItemId,
    kind: 'user',
    text: raw.promptText || '',
  } as ChatItem);
  const rawPrompt = syntheticPrompt
    ? syntheticPrompt.summary ||
      (syntheticPrompt.kind === 'learning-review'
        ? t('learningReviewFallback')
        : t('routinePromptFallback'))
    : stripMarkdown(summarizeBrowserContextInText(expandCitations(raw.promptText || '')));
  const promptTitle = rawPrompt || (raw.hasAttachments ? t('attachedFilesFallback') : t('messageFallback'));

  const rawAssistant = raw.assistantPreview ? visibleAssistantText(raw.assistantPreview).trim() : '';
  const cleanedAssistant = stripMarkdown(rawAssistant);
  let assistantPreview = isHeartbeatOkText(rawAssistant)
    ? t('heartbeatQuietPreview')
    : cleanedAssistant;
  if (!assistantPreview) {
    if (raw.hasWorkItems) {
      assistantPreview = stripMarkdown(raw.workPreview || '') || t('completedActions');
    } else {
      assistantPreview = t('noResponseYet');
    }
  }

  return {
    userItemId: raw.userItemId,
    index,
    promptTitle,
    assistantPreview,
    createdAtUnixMs: raw.createdAtUnixMs ?? 0,
    timeLabel: formatTurnTimestamp(raw.createdAtUnixMs, locale),
  };
}

function mergeEarlierAndLoadedTurns(
  earlierTurnIndex: EarlierTurnIndexEntry[] | undefined,
  loadedTurns: ThreadTurnEntry[],
  locale: AppLocale,
): ThreadTurnEntry[] {
  if (!earlierTurnIndex || earlierTurnIndex.length === 0) {
    return loadedTurns;
  }
  const loadedIds = new Set(loadedTurns.map((turn) => turn.userItemId));
  const seenEarlier = new Set<string>();
  const earlierEntries: ThreadTurnEntry[] = [];
  for (let i = 0; i < earlierTurnIndex.length; i += 1) {
    const raw = earlierTurnIndex[i];
    const id = raw?.userItemId?.trim();
    if (!raw || !id || loadedIds.has(id) || seenEarlier.has(id)) continue;
    seenEarlier.add(id);
    earlierEntries.push(buildEarlierTurnEntry(raw, earlierEntries.length, locale));
  }
  if (earlierEntries.length === 0) {
    return loadedTurns;
  }
  const offset = earlierEntries.length;
  const shiftedLoaded = loadedTurns.map((turn, idx) =>
    turn.index === offset + idx ? turn : { ...turn, index: offset + idx },
  );
  return [...earlierEntries, ...shiftedLoaded];
}

export interface ThreadTurnRailProps {
  items: ChatItem[];
  earlierTurnIndex?: EarlierTurnIndexEntry[];
  hasEarlierItems?: boolean;
  displayedRowCount?: number;
  threadId?: string;
  running?: boolean;
  transcriptRef: React.RefObject<HTMLDivElement | null>;
  virtualTurnOffsets?: ReadonlyMap<string, number> | null;
  onScrollToVirtualTurn?: (userItemId: string) => boolean;
  onEnsureAllVisible?: () => void;
  onBeforeNavigate?: () => void;
}

export const ThreadTurnRail: React.FC<ThreadTurnRailProps> = React.memo(({
  items,
  earlierTurnIndex,
  hasEarlierItems = false,
  displayedRowCount,
  threadId,
  running = false,
  transcriptRef,
  virtualTurnOffsets = null,
  onScrollToVirtualTurn,
  onEnsureAllVisible,
  onBeforeNavigate,
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const loadedTurns = useMemo(
    () => buildThreadTurns(items, running, locale, threadId),
    [items, running, locale, threadId],
  );
  const turns = useMemo(
    () => mergeEarlierAndLoadedTurns(earlierTurnIndex, loadedTurns, locale),
    [earlierTurnIndex, loadedTurns, locale],
  );
  const [activeIndex, setActiveIndex] = useState<number>(() => Math.max(0, turns.length - 1));
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [pendingTargetTurn, setPendingTargetTurn] = useState<{ userItemId: string; nonce: number } | null>(null);
  const dotsRef = useRef<HTMLDivElement | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const navNonceRef = useRef<number>(0);
  const pendingTargetTurnRef = useRef<{ userItemId: string; nonce: number } | null>(null);
  pendingTargetTurnRef.current = pendingTargetTurn;
  const lastActiveRef = useRef<number>(activeIndex);
  lastActiveRef.current = activeIndex;
  const turnsRef = useRef<ThreadTurnEntry[]>(turns);
  turnsRef.current = turns;
  const turnOffsetsCacheRef = useRef<{
    turnCount: number;
    firstTurnId: string;
    lastTurnId: string;
    itemCount: number;
    displayedRowCount: number | undefined;
    hasEarlierItems: boolean;
    clientHeight: number;
    clientWidth: number;
    offsets: Array<{ index: number; top: number }>;
  } | null>(null);

  const commitActiveIndex = useCallback((nextIndex: number) => {
    if (lastActiveRef.current === nextIndex) return;
    lastActiveRef.current = nextIndex;
    setActiveIndex(nextIndex);
  }, []);

  useEffect(() => {
    turnOffsetsCacheRef.current = null;
    pendingTargetTurnRef.current = null;
    setPendingTargetTurn(null);
  }, [threadId]);

  useEffect(() => {
    if (!pendingTargetTurn) return;
    const timer = window.setTimeout(() => {
      setPendingTargetTurn((cur) => {
        if (cur?.nonce === pendingTargetTurn.nonce) {
          pendingTargetTurnRef.current = null;
          return null;
        }
        return cur;
      });
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [pendingTargetTurn]);

  useEffect(() => {
    if (turns.length === 0) {
      turnOffsetsCacheRef.current = null;
      setActiveIndex(0);
      setHoveredIndex(null);
      return;
    }
    setActiveIndex((prev) => (prev >= turns.length ? turns.length - 1 : prev));
  }, [turns.length]);

  useEffect(() => {
    const list = dotsRef.current;
    if (!list || list.scrollHeight <= list.clientHeight) return;
    const activeEl = list.children.item(activeIndex) as HTMLElement | null;
    if (!activeEl) return;
    const itemTop = activeEl.offsetTop;
    const itemBottom = itemTop + activeEl.offsetHeight;
    if (itemTop < list.scrollTop) {
      list.scrollTop = Math.max(0, itemTop - 4);
    } else if (itemBottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = itemBottom - list.clientHeight + 4;
    }
  }, [activeIndex, turns.length]);

  const cancelScheduledSync = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const syncActiveFromScroll = useCallback(() => {
    cancelScheduledSync();
    if (pendingTargetTurnRef.current !== null) return;
    const currentTurns = turnsRef.current;
    const container = transcriptRef.current;
    if (!container || currentTurns.length === 0) return;

    const { scrollTop, scrollHeight, clientHeight, clientWidth } = container;
    if (scrollHeight - scrollTop - clientHeight <= 48) {
      commitActiveIndex(currentTurns.length - 1);
      return;
    }

    const cache = turnOffsetsCacheRef.current;
    const firstTurnId = currentTurns[0]!.userItemId;
    const lastTurnId = currentTurns[currentTurns.length - 1]!.userItemId;
    let offsets: Array<{ index: number; top: number }>;
    if (virtualTurnOffsets && virtualTurnOffsets.size > 0) {
      // O(turns) arithmetic path when transcript is virtualized: zero DOM querySelectorAll / getBoundingClientRect sweeps.
      offsets = [];
      for (let idx = 0; idx < currentTurns.length; idx += 1) {
        const turn = currentTurns[idx]!;
        const top = virtualTurnOffsets.get(turn.userItemId);
        if (top !== undefined) {
          offsets.push({ index: idx, top });
        }
      }
    } else if (
      cache &&
      cache.turnCount === currentTurns.length &&
      cache.firstTurnId === firstTurnId &&
      cache.lastTurnId === lastTurnId &&
      cache.itemCount === items.length &&
      cache.displayedRowCount === displayedRowCount &&
      cache.hasEarlierItems === hasEarlierItems &&
      cache.clientHeight === clientHeight &&
      cache.clientWidth === clientWidth
    ) {
      offsets = cache.offsets;
    } else {
      const containerRect = container.getBoundingClientRect();
      const nodeById = new Map<string, HTMLElement>();
      const nodes = container.querySelectorAll<HTMLElement>('[data-turn-user-id]');
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        const id = el?.dataset.turnUserId;
        if (id) nodeById.set(id, el);
      }
      offsets = [];
      for (let idx = 0; idx < currentTurns.length; idx += 1) {
        const turn = currentTurns[idx]!;
        const node = nodeById.get(turn.userItemId);
        if (!node) continue;
        const top = node.getBoundingClientRect().top - containerRect.top + scrollTop;
        offsets.push({ index: idx, top });
      }
      turnOffsetsCacheRef.current = {
        turnCount: currentTurns.length,
        firstTurnId,
        lastTurnId,
        itemCount: items.length,
        displayedRowCount,
        hasEarlierItems,
        clientHeight,
        clientWidth,
        offsets,
      };
    }

    if (offsets.length === 0) return;
    const thresholdScrollTop = scrollTop + Math.min(180, clientHeight * 0.4);
    let nextIndex = offsets[0]!.index;
    for (let i = 0; i < offsets.length; i += 1) {
      const entry = offsets[i]!;
      if (entry.top <= thresholdScrollTop) {
        nextIndex = entry.index;
      } else {
        break;
      }
    }
    commitActiveIndex(nextIndex);
  }, [
    transcriptRef,
    virtualTurnOffsets,
    commitActiveIndex,
    cancelScheduledSync,
    items.length,
    displayedRowCount,
    hasEarlierItems,
  ]);

  const scheduleSyncFromScroll = useCallback(() => {
    if (turnsRef.current.length === 0 || pendingTargetTurnRef.current !== null) return;
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      syncActiveFromScroll();
    });
  }, [syncActiveFromScroll]);

  const hasTurns = turns.length > 0;
  useEffect(() => {
    const container = transcriptRef.current;
    if (!container || !hasTurns) return;
    container.addEventListener('scroll', scheduleSyncFromScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', scheduleSyncFromScroll);
      cancelScheduledSync();
    };
  }, [transcriptRef, hasTurns, scheduleSyncFromScroll, cancelScheduledSync]);

  useEffect(() => {
    if (pendingTargetTurnRef.current !== null) return;
    const container = transcriptRef.current;
    if (!container || turns.length === 0) return;
    const { scrollTop, scrollHeight, clientHeight } = container;
    if (scrollHeight - scrollTop - clientHeight <= 48) {
      cancelScheduledSync();
      commitActiveIndex(turns.length - 1);
      return;
    }
    scheduleSyncFromScroll();
    return () => {
      cancelScheduledSync();
    };
  }, [
    transcriptRef,
    turns,
    displayedRowCount,
    hasEarlierItems,
    commitActiveIndex,
    scheduleSyncFromScroll,
    cancelScheduledSync,
  ]);

  const findTurnNode = useCallback(
    (userItemId: string): HTMLElement | null => {
      const root = transcriptRef.current ?? document;
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(userItemId)
          : userItemId.replace(/["\\]/g, '\\$&');
      return root.querySelector<HTMLElement>(`[data-turn-user-id="${escapedId}"]`);
    },
    [transcriptRef],
  );

  const scrollToTurnNode = useCallback(
    (target: HTMLElement | null, behavior: ScrollBehavior = 'smooth'): boolean => {
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior, block: 'start' });
        return true;
      }
      return false;
    },
    [],
  );

  useEffect(() => {
    if (!pendingTargetTurn) return;
    const target = findTurnNode(pendingTargetTurn.userItemId);
    if (!target) {
      // If the turn is loaded into displayedRows but virtualized outside the current window,
      // jump the virtualizer to its offset so the node mounts on the next commit.
      onScrollToVirtualTurn?.(pendingTargetTurn.userItemId);
      return;
    }
    onBeforeNavigate?.();
    if (scrollToTurnNode(target, virtualTurnOffsets ? 'auto' : 'smooth')) {
      turnOffsetsCacheRef.current = null;
      pendingTargetTurnRef.current = null;
      setPendingTargetTurn(null);
    }
  }, [
    pendingTargetTurn,
    items,
    displayedRowCount,
    hasEarlierItems,
    threadId,
    virtualTurnOffsets,
    onScrollToVirtualTurn,
    findTurnNode,
    scrollToTurnNode,
    onBeforeNavigate,
  ]);

  const handleSelectTurn = useCallback(
    (turn: ThreadTurnEntry) => {
      onBeforeNavigate?.();
      commitActiveIndex(turn.index);

      if (scrollToTurnNode(findTurnNode(turn.userItemId))) {
        pendingTargetTurnRef.current = null;
        setPendingTargetTurn(null);
        return;
      }

      if (onScrollToVirtualTurn?.(turn.userItemId)) {
        const nextPending = { userItemId: turn.userItemId, nonce: ++navNonceRef.current };
        pendingTargetTurnRef.current = nextPending;
        setPendingTargetTurn(nextPending);
        return;
      }

      const nextPending = { userItemId: turn.userItemId, nonce: ++navNonceRef.current };
      pendingTargetTurnRef.current = nextPending;
      setPendingTargetTurn(nextPending);
      onEnsureAllVisible?.();
    },
    [
      findTurnNode,
      scrollToTurnNode,
      onScrollToVirtualTurn,
      onEnsureAllVisible,
      onBeforeNavigate,
      commitActiveIndex,
    ],
  );

  if (turns.length === 0) return null;

  const previewTurn = hoveredIndex !== null ? turns[hoveredIndex] ?? null : null;

  return (
    <nav
      className="chat-turn-rail"
      aria-label={t('conversationTurnsAria')}
      onMouseLeave={() => setHoveredIndex(null)}
    >
      <div className="chat-turn-rail__dots" role="list" ref={dotsRef}>
        {turns.map((turn) => {
          const isActive = turn.index === activeIndex;
          const isHovered = turn.index === hoveredIndex;
          return (
            <button
              key={turn.userItemId}
              type="button"
              role="listitem"
              className={`chat-turn-rail__dot${isActive ? ' is-active' : ''}${isHovered ? ' is-hovered' : ''}`}
              aria-label={t('turnOfTotalWithPrompt', {
                current: turn.index + 1,
                total: turns.length,
                title: turn.promptTitle,
              })}
              aria-current={isActive ? 'step' : undefined}
              onMouseEnter={() => setHoveredIndex(turn.index)}
              onFocus={() => setHoveredIndex(turn.index)}
              onBlur={() => setHoveredIndex((curr) => (curr === turn.index ? null : curr))}
              onClick={() => handleSelectTurn(turn)}
            >
              <span className="chat-turn-rail__pip" />
            </button>
          );
        })}
      </div>

      {previewTurn ? (
        <div className="chat-turn-rail__card" role="tooltip">
          <div className="chat-turn-rail__card-title">{previewTurn.promptTitle}</div>
          <div className="chat-turn-rail__card-body">{previewTurn.assistantPreview}</div>
          <div className="chat-turn-rail__card-footer">
            <span className="chat-turn-rail__card-count">
              {t('turnCountOfTotal', { current: previewTurn.index + 1, total: turns.length })}
            </span>
            {previewTurn.timeLabel ? (
              <time className="chat-turn-rail__card-time">{previewTurn.timeLabel}</time>
            ) : null}
          </div>
        </div>
      ) : null}
    </nav>
  );
});
ThreadTurnRail.displayName = 'ThreadTurnRail';
