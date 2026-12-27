import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  GitBranch,
  LayoutGrid,
  ListTree,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import type { ModAgentItem } from '../../lib/mods/modTypes';
import type { ChatThreadSummary } from '../sidebar/types';
import {
  buildLiveAgentCards,
  openLayoutsSettings,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
  type LiveAgentCard,
  type LiveCardLane,
} from './layoutComposerTypes';
import { isWindowVisiblyActive, subscribeWindowResume } from '../app/windowVisibility';
import './orchestrator-deck.css';

export const ORCHESTRATOR_FOCUS_MODE_KEY = 'orchestrator-deck.focus-mode';
export const PROMPT_CACHE_TTL_MS = 5 * 60 * 1000;

export interface OrchestratorDeckBandProps extends LayoutBandBaseProps {
  orientation?: 'top' | 'side';
}

interface SubagentLeaf {
  id: string;
  threadId: string | null;
  title: string;
  role: string;
  lane: LiveCardLane;
  stepBadge: string | null;
  ageLabel: string;
  askCount: number;
  firstApprovalId: string | null;
}

interface CoordinatorNode {
  card: LiveAgentCard;
  stepBadge: string | null;
  liveSubagentCount: number;
  rolledUpAskCount: number;
  effectiveLane: LiveCardLane;
  children: SubagentLeaf[];
}

interface CardProgress {
  label: string;
  valueLabel: string;
  pct: number;
  tone: 'ok' | 'warn' | 'danger' | 'accent' | 'neutral';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('[contenteditable="true"]'))
  );
}

function formatCacheExpiry(anchorMs: number | null, nowMs: number): {
  label: string;
  tone: 'ok' | 'warn' | 'neutral';
} {
  if (!anchorMs || !Number.isFinite(anchorMs) || anchorMs <= 0) {
    return { label: 'exp. --', tone: 'neutral' };
  }
  const remainingMs = Math.max(0, PROMPT_CACHE_TTL_MS - Math.max(0, nowMs - anchorMs));
  const totalSec = Math.ceil(remainingMs / 1000);
  const label = `exp. ${Math.floor(totalSec / 60)}m ${String(totalSec % 60).padStart(2, '0')}s`;
  if (remainingMs === 0) return { label, tone: 'neutral' };
  return { label, tone: remainingMs <= 60_000 ? 'warn' : 'ok' };
}

function formatElapsedMs(elapsedMs: number | undefined, fallback: string): string {
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return fallback;
  }
  const totalSec = Math.floor(elapsedMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  return `${Math.floor(totalSec / 60)}m ${String(totalSec % 60).padStart(2, '0')}s`;
}

function extractStepBadge(
  thread: ChatThreadSummary | undefined,
  liveAgent: ModAgentItem | undefined
): string | null {
  const tool = liveAgent?.tool?.trim();
  if (tool) return tool;
  const state = thread?.sessionState?.trim();
  if (state && state !== 'idle' && state !== 'active' && state !== 'ready') return state;
  const match = thread?.title?.match(/\b([a-z0-9-]+(?:\s+\d+\/\d+)|\b\d+\/\d+)\b/i);
  return match?.[1] ?? null;
}

function parseStepRatio(stepBadge: string | null): { done: number; total: number; pct: number } | null {
  if (!stepBadge) return null;
  const match = stepBadge.match(/\b(\d+)\s*\/\s*(\d+)\b/);
  if (!match) return null;
  const done = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0 || done < 0) return null;
  return { done, total, pct: Math.min(100, Math.round((done / total) * 100)) };
}

function deriveCardProgress(
  node: CoordinatorNode,
  isActiveThread: boolean,
  activeCtxPct: number | null
): CardProgress | null {
  const ctx =
    node.card.contextPct !== null
      ? node.card.contextPct
      : isActiveThread
        ? activeCtxPct
        : null;
  if (ctx !== null && Number.isFinite(ctx)) {
    const clamped = Math.min(100, Math.max(0, Math.round(ctx)));
    const tone: CardProgress['tone'] =
      clamped > 88 ? 'danger' : clamped > 75 ? 'warn' : 'ok';
    return { label: 'ctx', valueLabel: `${clamped}%`, pct: clamped, tone };
  }

  const stepRatio = parseStepRatio(node.stepBadge);
  if (stepRatio) {
    return {
      label: 'step',
      valueLabel: `${stepRatio.done}/${stepRatio.total}`,
      pct: stepRatio.pct,
      tone: node.effectiveLane === 'needs-you' ? 'warn' : 'accent',
    };
  }

  if (node.children.length > 0) {
    const doneCount = node.children.filter((c) => c.lane === 'done').length;
    if (doneCount > 0) {
      return {
        label: 'delegates',
        valueLabel: `${doneCount}/${node.children.length}`,
        pct: Math.round((doneCount / node.children.length) * 100),
        tone: 'ok',
      };
    }
  }

  return null;
}

function formatLaneLabel(lane: LiveCardLane): string {
  switch (lane) {
    case 'needs-you':
      return 'Waiting';
    case 'working':
      return 'Running';
    case 'done':
      return 'Ready';
    default:
      return 'Idle';
  }
}

function countOwnAsks(card: LiveAgentCard, thread: ChatThreadSummary | undefined): number {
  const approvalFlag = thread?.pendingApproval ? 1 : 0;
  const inputCount = thread?.pendingUserInput
    ? Math.max(1, thread.pendingUserInput.questions?.length ?? 1)
    : 0;
  return Math.max(card.pendingAsks.length, approvalFlag + inputCount);
}

function mapSubagentLane(status: string | undefined): LiveCardLane {
  const s = (status ?? '').toLowerCase();
  if (s === 'waiting' || s === 'needs-you' || s === 'blocked' || s === 'error' || s === 'failed') {
    return 'needs-you';
  }
  if (s === 'running' || s === 'working' || s === 'active') return 'working';
  if (s === 'done' || s === 'completed') return 'done';
  return 'idle';
}

function buildCoordinatorTree(
  cards: readonly LiveAgentCard[],
  threads: readonly ChatThreadSummary[],
  liveAgents: readonly ModAgentItem[]
): CoordinatorNode[] {
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const agentByThreadId = new Map<string, ModAgentItem>();
  const threadIdByAgentId = new Map<string, string>();
  for (const a of liveAgents) {
    if (a.threadId) {
      agentByThreadId.set(a.threadId, a);
      threadIdByAgentId.set(a.id, a.threadId);
    }
  }

  const cardByThreadId = new Map(cards.map((c) => [c.threadId, c]));
  const childrenByParent = new Map<string, LiveAgentCard[]>();
  const childThreadIds = new Set<string>();

  for (const card of cards) {
    const thread = threadById.get(card.threadId);
    const liveAgent = agentByThreadId.get(card.threadId);
    const parentId =
      thread?.parentThreadId ??
      (liveAgent?.parentId
        ? threadIdByAgentId.get(liveAgent.parentId) ?? liveAgent.parentId
        : null);

    if (parentId && parentId !== card.threadId && cardByThreadId.has(parentId)) {
      childThreadIds.add(card.threadId);
      const list = childrenByParent.get(parentId) ?? [];
      list.push(card);
      childrenByParent.set(parentId, list);
    }
  }

  return sortCardsForPriorityCycle(cards.filter((c) => !childThreadIds.has(c.threadId)))
    .map((card) => {
      const thread = threadById.get(card.threadId);
      const liveAgent = agentByThreadId.get(card.threadId);
      const childCards = sortCardsForPriorityCycle(childrenByParent.get(card.threadId) ?? []);
      const seenChildIds = new Set<string>();

      const children: SubagentLeaf[] = childCards.map((childCard) => {
        seenChildIds.add(childCard.threadId);
        const childThread = threadById.get(childCard.threadId);
        const childAgent = agentByThreadId.get(childCard.threadId);
        const askCount = countOwnAsks(childCard, childThread);
        return {
          id: childCard.threadId,
          threadId: childCard.threadId,
          title: childCard.title,
          role: childThread?.subagentRole || childCard.agentLabel,
          lane: askCount > 0 ? 'needs-you' : childCard.lane,
          stepBadge: extractStepBadge(childThread, childAgent),
          ageLabel: formatElapsedMs(childAgent?.elapsedMs, childCard.ageLabel),
          askCount,
          firstApprovalId: childCard.pendingAsks.find((a) => a.kind === 'approval')?.id ?? null,
        };
      });

      for (const sub of thread?.activeSubagents ?? []) {
        const subKey = sub.childThreadId ?? sub.subagentId;
        if (!subKey || seenChildIds.has(subKey)) continue;
        seenChildIds.add(subKey);
        const lane = mapSubagentLane(sub.status);
        children.push({
          id: subKey,
          threadId: sub.childThreadId ?? null,
          title: sub.swarmMemberName || sub.typeName || sub.role || 'Subagent',
          role: sub.role || 'worker',
          lane,
          stepBadge: sub.status && sub.status !== 'idle' ? sub.status : null,
          ageLabel: 'live',
          askCount: lane === 'needs-you' ? 1 : 0,
          firstApprovalId: null,
        });
      }

      const ownAskCount = countOwnAsks(card, thread);
      const childAskSum = children.reduce((sum, leaf) => sum + leaf.askCount, 0);
      const rolledUpAskCount = ownAskCount + Math.max(childAskSum, thread?.waitingSubagentCount ?? 0);
      const liveSubagentCount = Math.max(
        thread?.liveSubagentCount ?? 0,
        children.filter((c) => c.lane === 'working' || c.lane === 'needs-you').length
      );
      const effectiveLane: LiveCardLane =
        rolledUpAskCount > 0 || children.some((c) => c.lane === 'needs-you')
          ? 'needs-you'
          : liveSubagentCount > 0 && card.lane === 'idle'
            ? 'working'
            : card.lane;

      return {
        card,
        stepBadge: extractStepBadge(thread, liveAgent),
        liveSubagentCount,
        rolledUpAskCount,
        effectiveLane,
        children,
      };
    })
    .sort((a, b) => {
      if (a.effectiveLane === 'needs-you' && b.effectiveLane !== 'needs-you') return -1;
      if (b.effectiveLane === 'needs-you' && a.effectiveLane !== 'needs-you') return 1;
      return b.rolledUpAskCount - a.rolledUpAskCount;
    });
}

const CacheExpiryMetric = React.memo<{ anchorMs: number | null }>(({ anchorMs }) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const tick = () => {
      if (!isWindowVisiblyActive()) return;
      setNowMs(Date.now());
    };
    const id = window.setInterval(tick, 1000);
    const unsubResume = subscribeWindowResume(tick);
    return () => {
      window.clearInterval(id);
      unsubResume();
    };
  }, []);
  const cacheExpiry = formatCacheExpiry(anchorMs, nowMs);
  return (
    <div
      className="orch-deck__metric"
      data-testid="orchestrator-cache-expiry"
      data-tone={cacheExpiry.tone}
    >
      <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="orch-deck__metric-val">{cacheExpiry.label}</span>
    </div>
  );
});
CacheExpiryMetric.displayName = 'CacheExpiryMetric';

export const OrchestratorDeckBand: React.FC<OrchestratorDeckBandProps> = ({
  orientation = 'top',
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
  onNewChat,
}) => {
  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');
  const contextSlice = useModHostSlice('context');

  const [focusMode, setFocusMode] = useExtensionSharedState<boolean>(
    ORCHESTRATOR_FOCUS_MODE_KEY,
    false
  );
  const [showTree, setShowTree] = useState<boolean>(true);
  const [collapseOverrides, setCollapseOverrides] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'f' || isEditableTarget(event.target)) return;
      event.preventDefault();
      setFocusMode(!focusMode);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusMode, setFocusMode]);

  const cards = useMemo(
    () =>
      buildLiveAgentCards({
        workspaces,
        threads,
        agents,
        selectedWorkspaceId,
        liveAsks,
        liveAgents,
        liveThreads,
        gitWorkspaceId: gitSlice.workspaceId,
        gitChangedCount: gitSlice.changedCount,
      }),
    [
      workspaces,
      threads,
      agents,
      selectedWorkspaceId,
      liveAsks,
      liveAgents,
      liveThreads,
      gitSlice.workspaceId,
      gitSlice.changedCount,
    ]
  );

  const coordinators = useMemo(
    () => buildCoordinatorTree(cards, threads, liveAgents),
    [cards, threads, liveAgents]
  );

  const normalizedQuery = query.trim().toLowerCase();
  const visibleCoordinators = useMemo(() => {
    if (!normalizedQuery) return coordinators;
    return coordinators.filter((node) => {
      const hay = [
        node.card.title,
        node.card.workspaceName,
        node.card.agentLabel,
        node.stepBadge ?? '',
        ...node.children.map((c) => `${c.title} ${c.role} ${c.stepBadge ?? ''}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [coordinators, normalizedQuery]);

  const totalAgentsCount = useMemo(
    () =>
      coordinators.length +
      coordinators.reduce((sum, node) => sum + node.children.length, 0),
    [coordinators]
  );
  const totalWaiting = coordinators.filter((c) => c.effectiveLane === 'needs-you').length;

  const activeThread = threads.find((t) => t.id === selectedThreadId) ?? threads[0] ?? null;
  const activeCard =
    cards.find((c) => c.threadId === (selectedThreadId ?? activeThread?.id)) ?? null;

  const ctxPct: number | null =
    typeof contextSlice.occupancyPct === 'number' &&
    Number.isFinite(contextSlice.occupancyPct) &&
    (contextSlice.maxTokens > 0 || contextSlice.occupancyPct > 0)
      ? Math.round(contextSlice.occupancyPct)
      : (activeCard?.contextPct ?? null);

  const ctxTone: 'ok' | 'warn' | 'danger' | 'neutral' =
    ctxPct === null ? 'neutral' : ctxPct > 88 ? 'danger' : ctxPct > 75 ? 'warn' : 'ok';

  const cacheAnchorMs = useMemo<number | null>(() => {
    const candidates = [
      activeThread?.lastTurnAtUnixMs ?? 0,
      activeThread?.updatedAtUnixMs ?? 0,
      contextSlice.updatedAtMs ?? 0,
    ].filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
    return candidates.length > 0 ? Math.max(...candidates) : null;
  }, [activeThread?.lastTurnAtUnixMs, activeThread?.updatedAtUnixMs, contextSlice.updatedAtMs]);

  const handleClearAndRecap = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('kite:insert-prompt', {
        detail: { text: '/compact', submit: true, source: 'orchestrator-deck' },
      })
    );
  }, []);

  const handleResolveApproval = useCallback(
    (
      event: React.MouseEvent,
      approvalId: string,
      threadId: string,
      decision: 'approve' | 'deny'
    ) => {
      event.stopPropagation();
      dispatchModIntent(
        { type: 'approval.resolve', approvalId, decision, threadId },
        { explicitUserGesture: true, sourceModId: 'layout-orchestrator-deck' }
      );
    },
    []
  );

  const handleToggleTree = useCallback(() => {
    setShowTree((prev) => !prev);
    setCollapseOverrides({});
  }, []);

  const toggleCollapse = useCallback(
    (event: React.MouseEvent, threadId: string, currentlyCollapsed: boolean) => {
      event.stopPropagation();
      setCollapseOverrides((prev) => ({ ...prev, [threadId]: !currentlyCollapsed }));
    },
    []
  );

  const renderRecapButton = (hideLabelOnNarrow: boolean) => (
    <button
      aria-label="Clear + Recap"
      className="orch-deck__recap-btn"
      data-testid="orchestrator-clear-recap-btn"
      data-urgent={ctxPct !== null && ctxPct > 75 ? 'true' : undefined}
      onClick={handleClearAndRecap}
      title="Run /compact to clear context and keep a concise recap"
      type="button"
    >
      <RotateCcw size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className={hideLabelOnNarrow ? 'orch-deck__recap-label' : undefined}>
        Clear + Recap
      </span>
    </button>
  );

  const renderTelemetryBlock = (layout: 'inline' | 'card') => (
    <div
      aria-label="Context and cache telemetry"
      className={layout === 'inline' ? 'orch-deck__telemetry-inline' : 'orch-telemetry-card'}
      data-testid="orchestrator-telemetry-strip"
    >
      <div className="orch-telemetry__row">
        <div className="orch-deck__metric" data-testid="orchestrator-ctx-telemetry" data-tone={ctxTone}>
          <span className="orch-deck__metric-dot" aria-hidden="true" />
          <span className="orch-deck__metric-label">ctx</span>
          <span className="orch-deck__metric-val">{ctxPct !== null ? `${ctxPct}%` : '--'}</span>
          {ctxPct !== null && (
            <span
              className="orch-progress orch-progress--inline"
              aria-hidden="true"
              style={{ '--od-progress-pct': `${Math.min(100, Math.max(0, ctxPct))}%` } as React.CSSProperties}
            >
              <span className="orch-progress__fill" data-tone={ctxTone} />
            </span>
          )}
        </div>
        {layout === 'inline' && <CacheExpiryMetric anchorMs={cacheAnchorMs} />}
      </div>

      {layout === 'card' ? (
        <div className="orch-telemetry__row orch-telemetry__row--footer">
          <CacheExpiryMetric anchorMs={cacheAnchorMs} />
          {renderRecapButton(false)}
        </div>
      ) : (
        renderRecapButton(true)
      )}
    </div>
  );

  const renderSubagentTree = (node: CoordinatorNode, isCollapsed: boolean, unitSingular: string, unitPlural: string, showDetailControls: boolean) => {
    if (node.children.length === 0) return null;
    const { card } = node;
    return (
      <>
        <div className="orch-card__children-bar">
          <button
            aria-expanded={!isCollapsed}
            className="orch-card__toggle"
            data-testid={`orchestrator-toggle-${card.threadId}`}
            onClick={(e) => toggleCollapse(e, card.threadId, isCollapsed)}
            type="button"
          >
            {isCollapsed ? (
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
            )}
            <span>
              {node.children.length} {node.children.length === 1 ? unitSingular : unitPlural}
            </span>
          </button>
        </div>

        {!isCollapsed && (
          <div className="orch-subagents" data-testid={`orchestrator-subagents-${card.threadId}`}>
            {node.children.map((child) => (
              <div
                key={child.id}
                className="orch-subagent-row"
                data-active={child.threadId && child.threadId === selectedThreadId ? 'true' : undefined}
                data-lane={child.lane}
                data-testid={`orchestrator-subagent-${child.id}`}
                onClick={() => { if (child.threadId) onSelectThread(child.threadId); }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && child.threadId) {
                    e.preventDefault();
                    onSelectThread(child.threadId);
                  }
                }}
                role={child.threadId ? 'button' : undefined}
                tabIndex={child.threadId ? 0 : undefined}
              >
                <span className="orch-subagent-row__dot" aria-hidden="true" />
                <span className="orch-subagent-row__title" title={child.title}>{child.title}</span>
                {showDetailControls && child.stepBadge && (
                  <span className="orch-badge orch-badge--step">{child.stepBadge}</span>
                )}
                {child.askCount > 0 && (
                  <span className="orch-subagent-row__ask">{child.askCount} ask</span>
                )}
                <span className="orch-card__age">{child.ageLabel}</span>
                {showDetailControls && child.firstApprovalId && child.threadId && (
                  <button
                    aria-label={`Approve ${child.title}`}
                    className="orch-card__micro-btn orch-card__micro-btn--ok"
                    onClick={(e) => handleResolveApproval(e, child.firstApprovalId!, child.threadId!, 'approve')}
                    type="button"
                  >
                    <Check size={14} strokeWidth={1.5} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </>
    );
  };

  const renderCard = (node: CoordinatorNode, index: number) => {
    const { card } = node;
    const isSelected = selectedThreadId === card.threadId;
    const hasSelectedChild = node.children.some((c) => c.threadId === selectedThreadId);
    const isDimmed =
      focusMode && !(node.effectiveLane === 'needs-you' || isSelected || hasSelectedChild);
    const isCollapsed =
      collapseOverrides[card.threadId] !== undefined ? collapseOverrides[card.threadId] : !showTree;
    const firstApproval = card.pendingAsks.find((a) => a.kind === 'approval');
    const isSide = orientation === 'side';
    const isFeaturedSide =
      isSide &&
      (index === 0 || isSelected || hasSelectedChild || node.effectiveLane === 'needs-you');
    const progress = deriveCardProgress(node, card.threadId === activeThread?.id, ctxPct);

    const handleSelectKey = (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelectThread(card.threadId);
      }
    };

    if (isSide && !isFeaturedSide) {
      return (
        <article
          key={card.id}
          className="orch-card orch-card--compact"
          data-active={isSelected ? 'true' : undefined}
          data-dimmed={isDimmed ? 'true' : undefined}
          data-lane={node.effectiveLane}
          data-testid={`orchestrator-card-${card.threadId}`}
          data-variant="compact"
        >
          <div
            className="orch-compact-row"
            onClick={() => onSelectThread(card.threadId)}
            onKeyDown={handleSelectKey}
            role="button"
            tabIndex={0}
          >
            <Bot className="orch-compact-row__icon" size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="orch-compact-row__title" title={card.title}>{card.title}</span>
            <span className="orch-compact-row__status">
              <span>{formatLaneLabel(node.effectiveLane).toLowerCase()}</span>
              <span className="orch-card__dot" aria-hidden="true" />
            </span>
          </div>
          {renderSubagentTree(node, isCollapsed, 'delegate', 'delegates', false)}
        </article>
      );
    }

    return (
      <article
        key={card.id}
        className="orch-card"
        data-active={isSelected ? 'true' : undefined}
        data-dimmed={isDimmed ? 'true' : undefined}
        data-lane={node.effectiveLane}
        data-testid={`orchestrator-card-${card.threadId}`}
        data-variant={isSide ? 'featured' : 'deck'}
      >
        <div
          className="orch-card__main"
          onClick={() => onSelectThread(card.threadId)}
          onKeyDown={handleSelectKey}
          role="button"
          tabIndex={0}
        >
          <div className="orch-card__head">
            <div className="orch-card__heading">
              <span className="orch-card__dot" aria-hidden="true" />
              <span className="orch-card__title" title={card.title}>{card.title}</span>
            </div>
            <div className="orch-card__head-right">
              {isSide ? (
                <span className="orch-status-chip" data-lane={node.effectiveLane}>
                  <span className="orch-status-chip__dot" aria-hidden="true" />
                  <span>{formatLaneLabel(node.effectiveLane)}</span>
                </span>
              ) : (
                <span className="orch-card__age">{card.ageLabel}</span>
              )}
            </div>
          </div>

          <div className="orch-card__subtitle">
            <span>{card.workspaceName}</span>
            <span aria-hidden="true">·</span>
            <span>{card.agentLabel}</span>
            {node.liveSubagentCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{node.liveSubagentCount} active</span>
              </>
            )}
          </div>

          {(node.rolledUpAskCount > 0 || node.stepBadge || firstApproval) && (
            <div className="orch-card__meta">
              <div className="orch-card__badges">
                {node.rolledUpAskCount > 0 && (
                  <span className="orch-card__rollup" data-testid={`orchestrator-rollup-${card.threadId}`}>
                    <span className="orch-card__rollup-dot" aria-hidden="true" />
                    <span>{node.rolledUpAskCount} {node.rolledUpAskCount === 1 ? 'ask' : 'asks'}</span>
                  </span>
                )}
                {node.stepBadge && (
                  <span className="orch-badge orch-badge--step" data-testid={`orchestrator-step-${card.threadId}`}>
                    <span>{node.stepBadge}</span>
                  </span>
                )}
              </div>

              {firstApproval && (
                <div className="orch-card__quick-actions">
                  <button
                    aria-label={`Approve ${card.title}`}
                    className="orch-card__micro-btn orch-card__micro-btn--ok"
                    onClick={(e) => handleResolveApproval(e, firstApproval.id, card.threadId, 'approve')}
                    type="button"
                  >
                    <Check size={14} strokeWidth={1.5} />
                  </button>
                  <button
                    aria-label={`Deny ${card.title}`}
                    className="orch-card__micro-btn orch-card__micro-btn--danger"
                    onClick={(e) => handleResolveApproval(e, firstApproval.id, card.threadId, 'deny')}
                    type="button"
                  >
                    <X size={14} strokeWidth={1.5} />
                  </button>
                </div>
              )}
            </div>
          )}

          {progress && (
            <div className="orch-card__progress-group">
              <div
                className="orch-progress"
                aria-hidden="true"
                style={{ '--od-progress-pct': `${progress.pct}%` } as React.CSSProperties}
              >
                <span className="orch-progress__fill" data-tone={progress.tone} />
              </div>
              <div className="orch-card__progress-meta">
                <span>{progress.label}</span>
                <span className="orch-card__progress-val">{progress.valueLabel}</span>
              </div>
            </div>
          )}
        </div>

        {renderSubagentTree(node, isCollapsed, 'subagent', 'subagents', true)}
      </article>
    );
  };

  const renderCoordinatorGrid = () => (
    <div className="orch-deck__grid" data-testid="orchestrator-coordinator-grid">
      {visibleCoordinators.length === 0 ? (
        <div className="orch-deck__empty">
          <Bot size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>No coordinator threads active</span>
        </div>
      ) : (
        visibleCoordinators.map((node, index) => renderCard(node, index))
      )}
    </div>
  );

  return (
    <section
      aria-label="Orchestrator Deck"
      className={`orch-deck${orientation === 'side' ? ' orch-deck--side' : ''}`}
      data-focus-mode={focusMode ? 'true' : 'false'}
      data-orientation={orientation}
      data-testid="layout-band-orchestrator-deck"
    >
      <header className="orch-deck__header">
        <div className="orch-deck__identity">
          <span className="orch-deck__icon" aria-hidden="true">
            <GitBranch size={14} strokeWidth={1.5} />
          </span>
          <h2 className="orch-deck__title">Orchestrator Deck</h2>
          <span className="orch-deck__count" data-testid="orchestrator-agent-count">
            {totalAgentsCount} {orientation === 'side' ? '' : totalAgentsCount === 1 ? 'agent' : 'agents'}
          </span>
        </div>

        <div className="orch-deck__controls">
          {orientation === 'top' && (
            <>
              {renderTelemetryBlock('inline')}
              <span className="orch-deck__divider" aria-hidden="true" />
            </>
          )}

          <button
            aria-label={showTree ? 'Collapse subagent tree' : 'Expand subagent tree'}
            aria-pressed={showTree}
            className="orch-deck__toggle-btn"
            data-testid="orchestrator-tree-toggle"
            onClick={handleToggleTree}
            title={showTree ? 'Collapse all subagent trees' : 'Expand all subagent trees'}
            type="button"
          >
            <ListTree size={14} strokeWidth={1.5} aria-hidden="true" />
            {orientation === 'top' && <span>Tree</span>}
          </button>

          <button
            aria-label="Focus mode"
            aria-pressed={focusMode}
            className="orch-deck__toggle-btn"
            data-testid="orchestrator-focus-toggle"
            onClick={() => setFocusMode(!focusMode)}
            title="Isolate waiting and active threads (shortcut: F)"
            type="button"
          >
            <Eye size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>Focus</span>
            <kbd className="orch-deck__kbd">F</kbd>
          </button>

          {onNewChat && orientation === 'top' && (
            <button
              aria-label="New coordinator thread"
              className="orch-deck__icon-btn"
              onClick={onNewChat}
              title="New coordinator thread"
              type="button"
            >
              <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}

          <button
            aria-label="Layouts & Mods"
            className="orch-deck__icon-btn"
            data-testid="layout-open-settings-btn"
            onClick={openLayoutsSettings}
            title="Switch layout or open Layouts & Mods"
            type="button"
          >
            <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </header>

      {orientation === 'side' ? (
        <div className="orch-deck__side-scroll">
          <div className="orch-deck__rail-head">
            <span className="orch-deck__rail-title">Tactical rail</span>
            {totalWaiting > 0 && (
              <span className="orch-deck__rail-meta">{totalWaiting} waiting</span>
            )}
          </div>
          {renderTelemetryBlock('card')}
          <label className="orch-deck__search">
            <Search size={14} strokeWidth={1.5} aria-hidden="true" />
            <input
              aria-label="Filter coordinators and subagents"
              className="orch-deck__search-input"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter coordinators..."
              type="search"
              value={query}
            />
          </label>
          {renderCoordinatorGrid()}
        </div>
      ) : (
        renderCoordinatorGrid()
      )}
    </section>
  );
};
