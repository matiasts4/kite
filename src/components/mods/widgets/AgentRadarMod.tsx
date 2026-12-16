import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileCode2,
  Layers,
  Radar,
  Wrench,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModAgentItem, ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PackCharacterAvatar } from '../../ui/PackCharacterAvatar';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import './interactive-mods-v3.css';

export interface SwarmTreeGroup {
  root: ModAgentItem;
  children: ModAgentItem[];
  attentionCount: number;
  runningCount: number;
}

type AgentRadarViewMode = 'tree' | 'trail';

const agentStatusTone = (status: ModAgentItem['status']): ModTone =>
  status === 'running'
    ? 'ok'
    : status === 'needs-you'
      ? 'warn'
      : status === 'error'
        ? 'danger'
        : status === 'completed'
          ? 'ok'
          : 'neutral';

function formatElapsedClock(elapsedMs?: number): string {
  if (!elapsedMs || elapsedMs < 1000) return '0s';
  const totalSec = Math.floor(elapsedMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  return mins < 60
    ? `${mins}m ${String(totalSec % 60).padStart(2, '0')}s`
    : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function buildSwarmTreeGroups(
  agents: readonly ModAgentItem[],
  hideCompleted: boolean
): SwarmTreeGroup[] {
  const filtered = hideCompleted
    ? agents.filter((a) => a.status !== 'completed')
    : [...agents];
  const byId = new Set(filtered.map((a) => a.id));
  const childrenByParent = new Map<string, ModAgentItem[]>();
  const roots: ModAgentItem[] = [];

  for (const agent of filtered) {
    if (agent.parentId && byId.has(agent.parentId) && agent.parentId !== agent.id) {
      const bucket = childrenByParent.get(agent.parentId) ?? [];
      bucket.push(agent);
      childrenByParent.set(agent.parentId, bucket);
    } else {
      roots.push(agent);
    }
  }

  return roots.map((root) => {
    const children = childrenByParent.get(root.id) ?? [];
    const members = [root, ...children];
    const attentionCount = members.filter(
      (m) => m.status === 'needs-you' || m.status === 'error'
    ).length;
    const runningCount = members.filter((m) => m.status === 'running').length;
    return { root, children, attentionCount, runningCount };
  });
}

export const AgentRadarMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenFile,
  onOpenInDock,
}) => {
  const { locale, t } = useMessages(modsSecondaryAndArgosUiMessages);
  const agents = useModHostSlice('agents');
  const threads = useModHostSlice('threads');
  const git = useModHostSlice('git');

  const initialView: AgentRadarViewMode = config?.defaultView === 'trail' ? 'trail' : 'tree';
  const [viewMode, setViewMode] = useState<AgentRadarViewMode>(initialView);
  const [collapsedRoots, setCollapsedRoots] = useState<Record<string, boolean>>({});

  const hideCompleted = config?.hideCompleted === true;
  const showModelBadge = config?.showModelBadge !== false;
  const maxEntries = typeof config?.maxEntries === 'number' ? config.maxEntries : 10;

  const groups = useMemo(
    () => buildSwarmTreeGroups(agents, hideCompleted),
    [agents, hideCompleted]
  );

  const visibleTrailAgents = useMemo(() => {
    const filtered = hideCompleted ? agents.filter((a) => a.status !== 'completed') : agents;
    return filtered.slice(0, maxEntries);
  }, [agents, hideCompleted, maxEntries]);

  const threadTitleById = useMemo(
    () => new Map(threads.map((item) => [item.id, item.title])),
    [threads]
  );

  const touchedFiles = git.modifiedFiles.slice(0, 6);

  const totals = useMemo(() => {
    let running = 0;
    let attention = 0;
    for (const group of groups) {
      running += group.runningCount;
      attention += group.attentionCount;
    }
    return { running, attention, total: agents.length };
  }, [agents.length, groups]);

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'agent-radar',
    onLegacyAction: onAction,
  } as const;

  const openDockView = () => {
    if (onOpenInDock) {
      onOpenInDock();
      return;
    }
    dispatchModIntent({ type: 'mod.openDock', modId: 'agent-radar' }, intentOpts);
  };

  const focusAgent = (agent: ModAgentItem) =>
    dispatchModIntent(
      {
        type: 'agent.focus',
        agentId: agent.id,
        ...(agent.threadId ? { threadId: agent.threadId } : {}),
      },
      intentOpts
    );

  const focusThread = (threadId: string) =>
    dispatchModIntent({ type: 'thread.focus', threadId }, intentOpts);

  const handleOpenFile = (filePath: string) => {
    if (onOpenFile) {
      onOpenFile(filePath);
      return;
    }
    dispatchModIntent({ type: 'file.open', path: filePath }, intentOpts);
  };

  const toggleGroup = (rootId: string) =>
    setCollapsedRoots((prev) => ({ ...prev, [rootId]: !prev[rootId] }));

  const resolveStatusLabel = (status: ModAgentItem['status']): string => {
    switch (status) {
      case 'running':
        return t('agentStatusRunning');
      case 'completed':
        return t('agentStatusCompleted');
      case 'needs-you':
        return t('agentStatusNeedsYou');
      case 'error':
        return t('agentStatusError');
      case 'idle':
      default:
        return t('agentStatusIdle');
    }
  };

  const radarTitle = locale === 'es' ? 'Radar de Agentes' : 'Agent Radar';
  const treeTabLabel = locale === 'es' ? 'Árbol' : 'Tree';
  const trailTabLabel = locale === 'es' ? 'Actividad' : 'Trail';

  if (region === 'status-bar' || slot === 'status-bar') {
    const tone: ModTone =
      totals.attention > 0 ? 'warn' : totals.running > 0 ? 'ok' : 'neutral';
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${tone}`}
        data-testid="agent-radar-statusbar"
        onClick={openDockView}
        title={t('swarmTreeOpenTitle')}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          {totals.running > 0
            ? t('swarmTreeStatusActive', { count: totals.running })
            : t('swarmTreeStatusAgents', { count: totals.total })}
        </span>
        {touchedFiles.length > 0 && (
          <span className="hum-badge hum-tone--neutral">{touchedFiles.length}f</span>
        )}
        {totals.attention > 0 && (
          <span className="hum-badge hum-tone--warn">{totals.attention}!</span>
        )}
      </button>
    );
  }

  const renderNodeRow = (
    agent: ModAgentItem,
    opts?: {
      isRoot?: boolean;
      childCount?: number;
      attentionCount?: number;
      isCollapsed?: boolean;
      compactSidebar?: boolean;
    }
  ) => {
    const tone = agentStatusTone(agent.status);
    const isCoordinator = Boolean(opts?.isRoot && (opts.childCount ?? 0) > 0 && !agent.parentId);
    const agentRole = (agent as ModAgentItem & { role?: string | null }).role ?? agent.tool;
    const isCompactSidebar = Boolean(opts?.compactSidebar);
    const subtitleParts = isCompactSidebar
      ? []
      : [
          agent.tool ? agent.tool : null,
          agent.threadId ? threadTitleById.get(agent.threadId) ?? null : null,
        ].filter(Boolean);

    return (
      <div key={agent.id} className="hum-tree-row">
        {opts?.isRoot && (opts.childCount ?? 0) > 0 && (
          <button
            type="button"
            className="hum-icon-btn"
            aria-label={
              opts.isCollapsed
                ? t('swarmTreeExpandAria', { name: agent.name })
                : t('swarmTreeCollapseAria', { name: agent.name })
            }
            aria-expanded={!opts.isCollapsed}
            onClick={() => toggleGroup(agent.id)}
          >
            {opts.isCollapsed ? (
              <ChevronRight size={12} aria-hidden="true" />
            ) : (
              <ChevronDown size={12} aria-hidden="true" />
            )}
          </button>
        )}
        <button
          type="button"
          className={`hum-node-btn${isCompactSidebar ? ' hum-node-btn--compact' : ''} hum-tone--${tone}`}
          data-testid={`agent-radar-node-${agent.id}`}
          onClick={() => focusAgent(agent)}
        >
          <span className="hum-node-main">
            <span className="hum-dot" aria-hidden="true" />
            <PackCharacterAvatar
              isCoordinator={isCoordinator}
              name={agent.name}
              role={agentRole}
              state={agent.status}
              size={isCompactSidebar ? 'xs' : 'sm'}
            />
            <span className="hum-node-text">
              <span className="hum-node-name">{agent.name}</span>
              {subtitleParts.length > 0 && (
                <span className="hum-node-sub">
                  {agent.tool && (
                    <span className="hum-tool-pill">
                      <Wrench size={9} aria-hidden="true" />
                      <span>{agent.tool}</span>
                    </span>
                  )}
                  {agent.threadId && threadTitleById.get(agent.threadId) && (
                    <span>{threadTitleById.get(agent.threadId)}</span>
                  )}
                </span>
              )}
            </span>
          </span>
          <span className="hum-node-tail">
            {showModelBadge && agent.model && (
              <span className="hum-badge hum-tone--neutral">{agent.model}</span>
            )}
            {opts?.isRoot && (opts.attentionCount ?? 0) > 0 && (
              <span
                className="hum-badge hum-tone--warn"
                data-testid={`agent-radar-attention-${agent.id}`}
              >
                {opts.attentionCount === 1
                  ? t('swarmTreeAlertOne')
                  : t('swarmTreeAlertMany', { count: opts.attentionCount })}
              </span>
            )}
            {agent.elapsedMs != null && agent.elapsedMs >= 1000 && (
              <span className="hum-clock">{formatElapsedClock(agent.elapsedMs)}</span>
            )}
          </span>
        </button>
        {agent.threadId && (
          <button
            type="button"
            className="hum-icon-btn"
            data-testid={`agent-radar-thread-${agent.id}`}
            title={t('swarmTreeGoThreadTitle')}
            aria-label={t('swarmTreeGoThreadAria', { name: agent.name })}
            onClick={() => focusThread(agent.threadId!)}
          >
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section
        className="hum-sidebar-card"
        data-testid="agent-radar-sidebar"
        aria-label={radarTitle}
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={openDockView}
            title={t('swarmTreeOpenDockTitle')}
          >
            <Radar size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{radarTitle}</span>
          </button>
          <span className={`hum-badge hum-tone--${totals.attention > 0 ? 'warn' : 'ok'}`}>
            {totals.running}/{totals.total}
          </span>
        </div>

        {groups.length === 0 ? (
          <div className="hum-empty" data-testid="agent-radar-empty">
            <span>{t('swarmTreeEmpty')}</span>
          </div>
        ) : (
          <div className="hum-list" data-testid="agent-radar-groups">
            {groups.slice(0, 4).map((group) => {
              const isCollapsed = Boolean(collapsedRoots[group.root.id]);
              return (
                <div key={group.root.id} className="hum-tree-group">
                  {renderNodeRow(group.root, {
                    isRoot: true,
                    childCount: group.children.length,
                    attentionCount: group.attentionCount,
                    isCollapsed,
                    compactSidebar: true,
                  })}
                  {!isCollapsed && group.children.length > 0 && (
                    <div className="hum-tree-children">
                      {[...group.children]
                        .sort((a, b) => {
                          const rank = (s: ModAgentItem['status']) =>
                            s === 'needs-you' || s === 'error' ? 0 : s === 'running' ? 1 : 2;
                          return rank(a.status) - rank(b.status);
                        })
                        .slice(0, 2)
                        .map((child) =>
                          renderNodeRow(child, { compactSidebar: true })
                        )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  return (
    <PanelShell
      surface="nested"
      padded
      className="hum-panel hum-panel--swarm"
      data-testid="agent-radar-dock"
    >
      <PanelHeader
        compact
        icon={<Radar size={14} aria-hidden="true" />}
        title={radarTitle}
        subtitle={t('agentTrailSubtitle', { running: totals.running, files: touchedFiles.length })}
        actions={
          <div className="hum-filter-row" role="tablist" aria-label={radarTitle}>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'tree'}
              className={`hum-filter-chip${viewMode === 'tree' ? ' hum-filter-chip--active' : ''}`}
              data-testid="agent-radar-tab-tree"
              onClick={() => setViewMode('tree')}
            >
              <Layers size={11} aria-hidden="true" />
              <span>{treeTabLabel}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'trail'}
              className={`hum-filter-chip${viewMode === 'trail' ? ' hum-filter-chip--active' : ''}`}
              data-testid="agent-radar-tab-trail"
              onClick={() => setViewMode('trail')}
            >
              <Activity size={11} aria-hidden="true" />
              <span>{trailTabLabel}</span>
            </button>
          </div>
        }
      />

      <div className="hum-summary-row">
        <span className="hum-summary-pill hum-tone--ok">
          {t('swarmTreeActivePill', { count: totals.running })}
        </span>
        {totals.attention > 0 && (
          <span className="hum-summary-pill hum-tone--warn">
            {t('swarmTreeAttentionPill', { count: totals.attention })}
          </span>
        )}
        <span className="hum-summary-pill hum-tone--neutral">
          {t('swarmTreeTotalPill', { count: totals.total })}
        </span>
      </div>

      <div className="hum-body">
        {viewMode === 'tree' ? (
          groups.length === 0 ? (
            <div className="hum-empty" data-testid="agent-radar-empty">
              <Wrench size={18} aria-hidden="true" />
              <span>{t('swarmTreeEmpty')}</span>
            </div>
          ) : (
            <div className="hum-list" data-testid="agent-radar-groups">
              {groups.map((group) => {
                const isCollapsed = Boolean(collapsedRoots[group.root.id]);
                return (
                  <div
                    key={group.root.id}
                    className="hum-item"
                    data-testid={`agent-radar-group-${group.root.id}`}
                  >
                    <div className="hum-tree-group">
                      {renderNodeRow(group.root, {
                        isRoot: true,
                        childCount: group.children.length,
                        attentionCount: group.attentionCount,
                        isCollapsed,
                      })}
                      {!isCollapsed && group.children.length > 0 && (
                        <div className="hum-tree-children">
                          {group.children.map((child) => renderNodeRow(child))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <>
            <div className="imv3-subbox">
              <span className="imv3-subbox__label">{t('agentTrailStepsHeading')}</span>
              <ol className="imv3-timeline" data-testid="agent-radar-steps">
                {visibleTrailAgents.length === 0 ? (
                  <li className="imv3-empty-line">
                    <Bot aria-hidden="true" size={14} />
                    <span>{t('agentTrailEmptySteps')}</span>
                  </li>
                ) : (
                  visibleTrailAgents.map((agent, idx) => {
                    const tone = agentStatusTone(agent.status);
                    return (
                      <li key={agent.id} className="imv3-commit-row">
                        <div className="imv3-commit-rail" aria-hidden="true">
                          <span className={`imv3-trail-node hum-tone--${tone}`} />
                          {idx < visibleTrailAgents.length - 1 && (
                            <span className="imv3-commit-stem" />
                          )}
                        </div>
                        <div className="imv3-commit-card">
                          <div className="imv3-commit-top">
                            <span className="imv3-commit-subject">{agent.name}</span>
                            <span className="hum-clock">
                              <Clock aria-hidden="true" size={10} />{' '}
                              {formatElapsedClock(agent.elapsedMs)}
                            </span>
                          </div>
                          <div className="imv3-commit-meta">
                            <span className={`hum-badge hum-tone--${tone}`}>
                              {agent.status === 'completed' && (
                                <CheckCircle2 aria-hidden="true" size={10} />
                              )}
                              {agent.status === 'needs-you' && (
                                <AlertTriangle aria-hidden="true" size={10} />
                              )}
                              <span>{agent.tool || resolveStatusLabel(agent.status)}</span>
                            </span>
                            {showModelBadge && agent.model && (
                              <span className="hum-mono">{agent.model}</span>
                            )}
                            <button
                              className="imv3-inline-action"
                              onClick={() => focusAgent(agent)}
                              type="button"
                            >
                              <span>{t('agentTrailFocusBtn')}</span>
                              <ArrowUpRight aria-hidden="true" size={10} />
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })
                )}
              </ol>
            </div>

            <div className="imv3-subbox">
              <span className="imv3-subbox__label">
                {t('agentTrailTouchedFiles', { count: touchedFiles.length })}
              </span>
              {touchedFiles.length === 0 ? (
                <div className="imv3-empty-line">{t('agentTrailEmptyFiles')}</div>
              ) : (
                <div className="imv3-file-chips">
                  {touchedFiles.map((file) => (
                    <button
                      key={file.path}
                      className="imv3-file-chip"
                      onClick={() => handleOpenFile(file.path)}
                      type="button"
                    >
                      <FileCode2 aria-hidden="true" size={12} />
                      <span className="hum-mono imv3-row-label">{file.path}</span>
                      {(file.insertions || file.deletions) && (
                        <span className="imv3-diff-delta">
                          +{file.insertions ?? 0}/-{file.deletions ?? 0}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </PanelShell>
  );
};

export default AgentRadarMod;
