import React, { useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight, Layers, Wrench } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModAgentItem, ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PackCharacterAvatar } from '../../ui/PackCharacterAvatar';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';

export interface SwarmTreeGroup {
  root: ModAgentItem;
  children: ModAgentItem[];
  attentionCount: number;
  runningCount: number;
}

const agentStatusTone = (status: ModAgentItem['status']): ModTone =>
  status === 'running' ? 'ok' : status === 'needs-you' ? 'warn' : status === 'error' ? 'danger' : 'neutral';

function formatElapsedClock(elapsedMs?: number): string {
  if (!elapsedMs || elapsedMs < 1000) return '0s';
  const totalSec = Math.floor(elapsedMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  return mins < 60 ? `${mins}m ${String(totalSec % 60).padStart(2, '0')}s` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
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

export const SwarmMiniTreeMod: React.FC<ModRendererProps> = ({
  region,
  config,
  onAction,
  onOpenInDock,
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const agents = useModHostSlice('agents');
  const threads = useModHostSlice('threads');
  const [collapsedRoots, setCollapsedRoots] = useState<Record<string, boolean>>({});

  const hideCompleted = config?.hideCompleted === true;
  const showModelBadge = config?.showModelBadge !== false;

  const groups = useMemo(
    () => buildSwarmTreeGroups(agents, hideCompleted),
    [agents, hideCompleted]
  );

  const threadTitleById = useMemo(
    () => new Map(threads.map((t) => [t.id, t.title])),
    [threads]
  );

  const totals = useMemo(() => {
    let running = 0;
    let attention = 0;
    for (const group of groups) {
      running += group.runningCount;
      attention += group.attentionCount;
    }
    return { running, attention, total: agents.length };
  }, [agents.length, groups]);

  const intentOpts = { explicitUserGesture: true, sourceModId: 'swarm-mini-tree', onLegacyAction: onAction } as const;
  const openDockView = () => {
    if (onOpenInDock) { onOpenInDock(); return; }
    dispatchModIntent({ type: 'mod.openDock', modId: 'swarm-mini-tree' }, intentOpts);
  };
  const focusAgent = (agent: ModAgentItem) =>
    dispatchModIntent(
      { type: 'agent.focus', agentId: agent.id, ...(agent.threadId ? { threadId: agent.threadId } : {}) },
      intentOpts
    );
  const focusThread = (threadId: string) => dispatchModIntent({ type: 'thread.focus', threadId }, intentOpts);
  const toggleGroup = (rootId: string) => setCollapsedRoots((prev) => ({ ...prev, [rootId]: !prev[rootId] }));

  if (region === 'status-bar') {
    const tone: ModTone =
      totals.attention > 0 ? 'warn' : totals.running > 0 ? 'ok' : 'neutral';
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${tone}`}
        data-testid="swarm-mini-tree-statusbar"
        onClick={openDockView}
        title={t('swarmTreeOpenTitle')}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          {totals.running > 0
            ? t('swarmTreeStatusActive', { count: totals.running })
            : t('swarmTreeStatusAgents', { count: totals.total })}
        </span>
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
    }
  ) => {
    const tone = agentStatusTone(agent.status);
    const isCoordinator = Boolean(opts?.isRoot && (opts.childCount ?? 0) > 0 && !agent.parentId);
    const agentRole = (agent as ModAgentItem & { role?: string | null }).role ?? agent.tool;
    const subtitleParts = [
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
          className={`hum-node-btn hum-tone--${tone}`}
          data-testid={`swarm-node-${agent.id}`}
          onClick={() => focusAgent(agent)}
        >
          <span className="hum-node-main">
            <span className="hum-dot" aria-hidden="true" />
            <PackCharacterAvatar
              isCoordinator={isCoordinator}
              name={agent.name}
              role={agentRole}
              state={agent.status}
              size="sm"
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
                data-testid={`swarm-attention-${agent.id}`}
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
            data-testid={`swarm-thread-${agent.id}`}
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

  if (region === 'sidebar') {
    return (
      <section
        className="hum-sidebar-card"
        data-testid="swarm-mini-tree-sidebar"
        aria-label={t('swarmTreeTitle')}
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={openDockView}
            title={t('swarmTreeOpenDockTitle')}
          >
            <Layers size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{t('swarmTreeTitle')}</span>
          </button>
          <span className={`hum-badge hum-tone--${totals.attention > 0 ? 'warn' : 'ok'}`}>
            {totals.running}/{totals.total}
          </span>
        </div>

        {groups.length === 0 ? (
          <div className="hum-empty" data-testid="swarm-mini-tree-empty">
            <span>{t('swarmTreeEmpty')}</span>
          </div>
        ) : (
          <div className="hum-list" data-testid="swarm-mini-tree-groups">
            {groups.slice(0, 4).map((group) => {
              const isCollapsed = Boolean(collapsedRoots[group.root.id]);
              return (
                <div key={group.root.id} className="hum-tree-group">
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
      data-testid="swarm-mini-tree-dock"
    >
      <PanelHeader
        compact
        icon={<Layers size={14} aria-hidden="true" />}
        title={t('swarmTreeTitle')}
        subtitle={t('swarmTreeSubtitle')}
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
        {groups.length === 0 ? (
          <div className="hum-empty" data-testid="swarm-mini-tree-empty">
            <Wrench size={18} aria-hidden="true" />
            <span>{t('swarmTreeEmpty')}</span>
          </div>
        ) : (
          <div className="hum-list" data-testid="swarm-mini-tree-groups">
            {groups.map((group) => {
              const isCollapsed = Boolean(collapsedRoots[group.root.id]);
              return (
                <div
                  key={group.root.id}
                  className="hum-item"
                  data-testid={`swarm-group-${group.root.id}`}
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
        )}
      </div>
    </PanelShell>
  );
};

export default SwarmMiniTreeMod;
