import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle, Bot, Check, ChevronDown, ChevronRight, Clock, Cpu,
  Eye, GitBranch, LayoutGrid, Plus, RotateCcw, Search, Sparkles, X,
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
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return fallback;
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
      (liveAgent?.parentId ? threadIdByAgentId.get(liveAgent.parentId) ?? liveAgent.parentId : null);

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
  const [collapsedById, setCollapsedById] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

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
      workspaces, threads, agents, selectedWorkspaceId,
      liveAsks, liveAgents, liveThreads, gitSlice.workspaceId, gitSlice.changedCount,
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
        node.card.title, node.card.workspaceName, node.card.agentLabel, node.stepBadge ?? '',
        ...node.children.map((c) => `${c.title} ${c.role} ${c.stepBadge ?? ''}`),
      ].join(' ').toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [coordinators, normalizedQuery]);

  const totalNeedsYou = coordinators.filter((c) => c.effectiveLane === 'needs-you').length;
  const totalActive = coordinators.filter((c) => c.effectiveLane === 'working').length;

  const activeThread = threads.find((t) => t.id === selectedThreadId) ?? threads[0] ?? null;
  const activeCard = cards.find((c) => c.threadId === (selectedThreadId ?? activeThread?.id)) ?? null;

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

  const cacheExpiry = formatCacheExpiry(cacheAnchorMs, nowMs);

  const handleClearAndRecap = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('kite:insert-prompt', {
        detail: { text: '/compact', submit: true, source: 'orchestrator-deck' },
      })
    );
  }, []);

  const handleResolveApproval = useCallback(
    (event: React.MouseEvent, approvalId: string, threadId: string, decision: 'approve' | 'deny') => {
      event.stopPropagation();
      dispatchModIntent(
        { type: 'approval.resolve', approvalId, decision, threadId },
        { explicitUserGesture: true, sourceModId: 'layout-orchestrator-deck' }
      );
    },
    []
  );

  const toggleCollapse = useCallback((event: React.MouseEvent, threadId: string) => {
    event.stopPropagation();
    setCollapsedById((prev) => ({ ...prev, [threadId]: !prev[threadId] }));
  }, []);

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
          <span className="orch-deck__icon" aria-hidden="true"><GitBranch size={13} /></span>
          <h2 className="orch-deck__title">Orchestrator Deck</h2>
          <span className="orch-deck__summary">
            <span>{totalActive} active</span>
            {totalNeedsYou > 0 && (
              <>
                <span>·</span>
                <span className="orch-deck__summary-urgent">{totalNeedsYou} needs you</span>
              </>
            )}
          </span>
        </div>

        <div className="orch-deck__controls">
          <button
            aria-pressed={focusMode}
            className="orch-deck__focus-pill"
            data-testid="orchestrator-focus-toggle"
            onClick={() => setFocusMode(!focusMode)}
            title="Isolate Needs You and active workspace (shortcut: F)"
            type="button"
          >
            <Eye size={12} aria-hidden="true" />
            <span>Focus</span>
            <kbd className="orch-deck__kbd">F</kbd>
          </button>
          {onNewChat && (
            <button className="orch-deck__btn" onClick={onNewChat} title="New coordinator thread" type="button">
              <Plus size={12} aria-hidden="true" />
              <span>New</span>
            </button>
          )}
          <button
            aria-label="Layouts & Mods"
            className="orch-deck__btn"
            data-testid="layout-open-settings-btn"
            onClick={openLayoutsSettings}
            title="Switch layout or open Layouts & Mods"
            type="button"
          >
            <LayoutGrid size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div aria-label="Context and cache telemetry" className="orch-deck__telemetry" data-testid="orchestrator-telemetry-strip">
        <div className="orch-deck__telemetry-left">
          <div className="orch-deck__metric" data-testid="orchestrator-ctx-telemetry" data-tone={ctxTone}>
            <span className="orch-deck__metric-dot" aria-hidden="true" />
            <span>ctx</span>
            <span className="orch-deck__metric-val">{ctxPct !== null ? `${ctxPct}%` : '--'}</span>
            {ctxPct !== null && (
              <span
                className="orch-deck__spark"
                aria-hidden="true"
                style={{ '--od-spark-pct': `${Math.min(100, Math.max(0, ctxPct))}%` } as React.CSSProperties}
              >
                <span className="orch-deck__spark-fill" />
              </span>
            )}
          </div>
          <div className="orch-deck__metric" data-testid="orchestrator-cache-expiry" data-tone={cacheExpiry.tone}>
            <Clock size={11} aria-hidden="true" />
            <span className="orch-deck__metric-val">{cacheExpiry.label}</span>
          </div>
        </div>

        <div className="orch-deck__telemetry-right">
          <button
            className="orch-deck__recap-btn"
            data-testid="orchestrator-clear-recap-btn"
            data-urgent={ctxPct !== null && ctxPct > 75 ? 'true' : undefined}
            onClick={handleClearAndRecap}
            title="Run /compact to clear context and keep a concise recap"
            type="button"
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>Clear + Recap</span>
          </button>
        </div>
      </div>

      {orientation === 'side' && (
        <div className="orch-deck__filter-row">
          <label className="orch-deck__search">
            <Search size={12} aria-hidden="true" />
            <input
              aria-label="Filter coordinators and subagents"
              className="orch-deck__search-input"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter coordinators..."
              type="search"
              value={query}
            />
          </label>
        </div>
      )}

      <div className="orch-deck__grid" data-testid="orchestrator-coordinator-grid">
        {visibleCoordinators.length === 0 ? (
          <div className="orch-deck__empty">
            <Sparkles size={13} aria-hidden="true" />
            <span>No coordinator threads active</span>
          </div>
        ) : (
          visibleCoordinators.map((node) => {
            const { card } = node;
            const isSelected = selectedThreadId === card.threadId;
            const hasSelectedChild = node.children.some((c) => c.threadId === selectedThreadId);
            const isDimmed = focusMode && !(node.effectiveLane === 'needs-you' || isSelected || hasSelectedChild);
            const isCollapsed = Boolean(collapsedById[card.threadId]);
            const firstApproval = card.pendingAsks.find((a) => a.kind === 'approval');

            return (
              <article
                key={card.id}
                className="orch-card"
                data-active={isSelected ? 'true' : undefined}
                data-dimmed={isDimmed ? 'true' : undefined}
                data-lane={node.effectiveLane}
                data-testid={`orchestrator-card-${card.threadId}`}
              >
                <div
                  className="orch-card__main"
                  onClick={() => onSelectThread(card.threadId)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectThread(card.threadId);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <div className="orch-card__top">
                    <div className="orch-card__top-left">
                      <span className="orch-card__dot" aria-hidden="true" />
                      <span className="orch-card__ws">{card.workspaceName}</span>
                    </div>
                    <div className="orch-card__top-right">
                      {node.rolledUpAskCount > 0 && (
                        <span className="orch-card__rollup" data-testid={`orchestrator-rollup-${card.threadId}`}>
                          <AlertCircle size={10} aria-hidden="true" />
                          <span>{node.rolledUpAskCount} {node.rolledUpAskCount === 1 ? 'ask' : 'asks'}</span>
                        </span>
                      )}
                      <span className="orch-card__age">{card.ageLabel}</span>
                    </div>
                  </div>

                  <div className="orch-card__title" title={card.title}>{card.title}</div>

                  <div className="orch-card__meta">
                    <div className="orch-card__badges">
                      <span className="orch-badge"><Bot size={10} aria-hidden="true" /><span>{card.agentLabel}</span></span>
                      {node.stepBadge && (
                        <span className="orch-badge orch-badge--step" data-testid={`orchestrator-step-${card.threadId}`}>
                          <Cpu size={10} aria-hidden="true" />
                          <span>{node.stepBadge}</span>
                        </span>
                      )}
                      {node.liveSubagentCount > 0 && (
                        <span className="orch-badge orch-badge--live">{node.liveSubagentCount} live</span>
                      )}
                    </div>

                    {firstApproval && (
                      <div className="orch-card__quick-actions" data-visible="true">
                        <button
                          aria-label={`Approve ${card.title}`}
                          className="orch-card__micro-btn orch-card__micro-btn--ok"
                          onClick={(e) => handleResolveApproval(e, firstApproval.id, card.threadId, 'approve')}
                          type="button"
                        >
                          <Check size={11} />
                        </button>
                        <button
                          aria-label={`Deny ${card.title}`}
                          className="orch-card__micro-btn orch-card__micro-btn--danger"
                          onClick={(e) => handleResolveApproval(e, firstApproval.id, card.threadId, 'deny')}
                          type="button"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {node.children.length > 0 && (
                  <>
                    <div className="orch-card__children-bar">
                      <button
                        aria-expanded={!isCollapsed}
                        className="orch-card__toggle"
                        data-testid={`orchestrator-toggle-${card.threadId}`}
                        onClick={(e) => toggleCollapse(e, card.threadId)}
                        type="button"
                      >
                        {isCollapsed ? <ChevronRight size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                        <span>{node.children.length} {node.children.length === 1 ? 'subagent' : 'subagents'}</span>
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
                            {child.stepBadge && <span className="orch-badge orch-badge--step">{child.stepBadge}</span>}
                            {child.askCount > 0 && <span className="orch-subagent-row__ask">{child.askCount} ask</span>}
                            <span className="orch-card__age">{child.ageLabel}</span>
                            {child.firstApprovalId && child.threadId && (
                              <button
                                aria-label={`Approve ${child.title}`}
                                className="orch-card__micro-btn orch-card__micro-btn--ok"
                                onClick={(e) => handleResolveApproval(e, child.firstApprovalId!, child.threadId!, 'approve')}
                                type="button"
                              >
                                <Check size={11} />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })
        )}
      </div>
    </section>
  );
};
