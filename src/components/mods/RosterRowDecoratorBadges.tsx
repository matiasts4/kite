import React from 'react';
import { translate, useMessages, type AppLocale } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import { evaluateModShowWhen, resolveModToneRules } from '../../lib/mods/modHostContext';
import { dispatchModIntent, resolveModIntentTemplate } from '../../lib/mods/modIntentDispatcher';
import { getManifestDataSlices } from '../../lib/mods/modSchema';
import type {
  ActiveRegionMod, ModHostSnapshot, ModIntent, ModTone, ModWidgetAction, ModWidgetConfig,
} from '../../lib/mods/modTypes';
import { useModHostSnapshot } from '../../lib/mods/useModHostSlice';
import { useRegionModsForSlot } from '../../lib/mods/useRegionMods';
import './mods.css';
import './mods-slots.css';

export type RosterRowBadgeSlot = 'thread-row.badge' | 'workspace-row.badge' | 'agent-row.badge';

export interface RosterRowDecoratorBadgesProps {
  slot: RosterRowBadgeSlot;
  entityId: string;
  workspaceId?: string | null;
  mode?: 'code' | 'chat';
  maxBadges?: number;
  onAction?: (action: ModWidgetAction) => void;
}

interface RowBadge {
  modId: string;
  label: string;
  title: string;
  tone: ModTone;
  intent: ModIntent;
}

function formatElapsedShort(elapsedMs: number): string {
  const sec = Math.max(0, Math.floor(elapsedMs / 1000));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60 ? `${mins % 60}m` : ''}`;
}

function resolveIntent(widget: ModWidgetConfig | undefined, item: Record<string, unknown>, fallback: ModIntent): ModIntent {
  if (widget?.itemAction) {
    const resolved = resolveModIntentTemplate(widget.itemAction, item);
    if (resolved) return resolved;
  }
  return widget?.intent ?? widget?.action ?? fallback;
}

function deriveThreadBadge(
  mod: ActiveRegionMod, entityId: string, snapshot: ModHostSnapshot,
  widget: ModWidgetConfig | undefined, config: Record<string, unknown>,
  locale: AppLocale
): RowBadge | null {
  const thread = snapshot.threads.find((t) => t.id === entityId);
  const asks = snapshot.asks.filter((a) => a.threadId === entityId);
  const slices = new Set(getManifestDataSlices(mod.manifest));
  const fallback: ModIntent = { type: 'thread.focus', threadId: entityId };

  if (asks.length > 0 && (slices.has('asks') || thread?.contextPct == null)) {
    const urgent = asks.some((a) => a.urgent || a.kind === 'error');
    const tone = resolveModToneRules(widget?.toneRules, snapshot, urgent ? 'danger' : 'warn', config);
    return {
      modId: mod.manifest.id,
      label: translate(modsPrimaryMessages, 'badgeAskCount', { count: asks.length }, locale),
      title: asks[0].title || translate(modsPrimaryMessages, 'badgePendingCount', { count: asks.length }, locale),
      tone,
      intent: resolveIntent(widget, { id: entityId, threadId: entityId }, fallback),
    };
  }
  if (thread?.contextPct != null) {
    const pct = Math.max(0, Math.min(100, Math.round(thread.contextPct)));
    const tone = resolveModToneRules(widget?.toneRules, snapshot, pct >= 85 ? 'danger' : pct >= 65 ? 'warn' : 'ok', config);
    return {
      modId: mod.manifest.id,
      label: `${pct}%`,
      title: translate(modsPrimaryMessages, 'badgeContextTitle', { name: mod.manifest.name, pct }, locale),
      tone,
      intent: resolveIntent(widget, { id: entityId, threadId: entityId, contextPct: pct }, fallback),
    };
  }
  if (thread?.needsYou) {
    return {
      modId: mod.manifest.id,
      label: translate(modsPrimaryMessages, 'badgeInputLabel', undefined, locale),
      title: translate(modsPrimaryMessages, 'badgeNeedsInputTitle', { title: thread.title }, locale),
      tone: 'warn',
      intent: resolveIntent(widget, { id: entityId, threadId: entityId }, fallback),
    };
  }
  return null;
}

function deriveWorkspaceBadge(
  mod: ActiveRegionMod, entityId: string, snapshot: ModHostSnapshot,
  widget: ModWidgetConfig | undefined, config: Record<string, unknown>,
  locale: AppLocale
): RowBadge | null {
  const slices = new Set(getManifestDataSlices(mod.manifest));
  const isActiveGit = snapshot.git.workspaceId === entityId;

  if (isActiveGit && (slices.has('git') || mod.manifest.dataSources.includes('diffs') || mod.manifest.dataSources.includes('workspace'))) {
    const { branch, ahead, behind, changedCount } = snapshot.git;
    const arrows = `${ahead > 0 ? `↑${ahead}` : ''}${behind > 0 ? `↓${behind}` : ''}`;
    const label = arrows
      ? (changedCount > 0 ? `${arrows} · ${changedCount}Δ` : arrows)
      : changedCount > 0 ? `${changedCount}Δ` : branch;
    if (label) {
      const baseTone: ModTone = changedCount > 0 ? 'warn' : arrows ? 'accent' : 'ok';
      return {
        modId: mod.manifest.id,
        label,
        title: `${branch || snapshot.git.workspaceName}: ${label}`,
        tone: resolveModToneRules(widget?.toneRules, snapshot, baseTone, config),
        intent: resolveIntent(widget, { workspaceId: entityId, branch }, 'panel.open:diffs'),
      };
    }
  }
  if (slices.has('ports')) {
    const wsPort = snapshot.ports.find((p) => p.workspaceId === entityId);
    if (wsPort) {
      return {
        modId: mod.manifest.id,
        label: `:${wsPort.port}`,
        title: wsPort.url,
        tone: 'ok',
        intent: resolveIntent(widget, wsPort as unknown as Record<string, unknown>, { type: 'url.openBrowser', url: wsPort.url }),
      };
    }
  }
  if ((snapshot.session.workspaceId === entityId || isActiveGit) && (slices.has('tasks') || slices.has('oddSpecs'))) {
    const blocked = snapshot.tasks.items.filter((t) => t.status === 'blocked').length;
    const intent = widget?.intent ?? widget?.action ?? 'panel.open:tasks';
    if (blocked > 0) {
      return {
        modId: mod.manifest.id,
        label: translate(modsPrimaryMessages, 'badgeFailCount', { count: blocked }, locale),
        title: translate(modsPrimaryMessages, 'badgeBlockedTitle', { name: mod.manifest.name, count: blocked }, locale),
        tone: 'danger',
        intent,
      };
    }
    if (snapshot.tasks.inProgressCount > 0) {
      return {
        modId: mod.manifest.id,
        label: translate(modsPrimaryMessages, 'badgeRunCount', { count: snapshot.tasks.inProgressCount }, locale),
        title: translate(modsPrimaryMessages, 'badgeActiveTitle', { name: mod.manifest.name }, locale),
        tone: 'accent',
        intent,
      };
    }
    if (snapshot.tasks.completedCount > 0 && snapshot.tasks.pendingCount === 0) {
      return {
        modId: mod.manifest.id,
        label: translate(modsPrimaryMessages, 'badgePassLabel', undefined, locale),
        title: translate(modsPrimaryMessages, 'badgePassingTitle', { name: mod.manifest.name }, locale),
        tone: 'ok',
        intent,
      };
    }
  }
  return null;
}

function deriveAgentBadge(
  mod: ActiveRegionMod, entityId: string, snapshot: ModHostSnapshot,
  widget: ModWidgetConfig | undefined, config: Record<string, unknown>
): RowBadge | null {
  const agent = snapshot.agents.find((a) => a.id === entityId);
  const children = snapshot.agents.filter((a) => a.parentId === entityId);
  if (!agent && children.length === 0) return null;

  let label = '';
  let baseTone: ModTone = 'neutral';
  if (children.length > 0) {
    label = agent?.tool ? `${agent.tool} · ${children.length}w` : `${children.length}w`;
    baseTone = children.some((c) => c.status === 'needs-you' || c.status === 'error') ? 'warn' : 'accent';
  } else if (agent?.tool) {
    label = agent.elapsedMs && agent.elapsedMs >= 1000 ? `${agent.tool} · ${formatElapsedShort(agent.elapsedMs)}` : agent.tool;
    baseTone = agent.status === 'error' ? 'danger' : agent.status === 'needs-you' ? 'warn' : agent.status === 'running' ? 'ok' : 'neutral';
  } else if (agent?.elapsedMs && agent.elapsedMs >= 1000) {
    label = formatElapsedShort(agent.elapsedMs);
    baseTone = agent.status === 'running' ? 'ok' : 'neutral';
  } else {
    return null;
  }

  const fallback: ModIntent = { type: 'agent.focus', agentId: entityId, ...(agent?.threadId ? { threadId: agent.threadId } : {}) };
  return {
    modId: mod.manifest.id,
    label,
    title: `${agent?.name ?? entityId}: ${label}`,
    tone: resolveModToneRules(widget?.toneRules, snapshot, baseTone, config),
    intent: resolveIntent(widget, { agentId: entityId, threadId: agent?.threadId ?? '', childCount: children.length }, fallback),
  };
}

interface ActiveProps extends RosterRowDecoratorBadgesProps {
  enabledMods: ActiveRegionMod[];
  getConfig: (id: string, workspaceId?: string | null) => Record<string, unknown>;
}

const ActiveRosterRowDecoratorBadges: React.FC<ActiveProps> = ({
  slot, entityId, workspaceId, maxBadges = 2, onAction, enabledMods, getConfig,
}) => {
  const { locale } = useMessages(modsPrimaryMessages);
  const snapshot = useModHostSnapshot();
  const badges: RowBadge[] = [];

  for (const mod of enabledMods) {
    if (badges.length >= maxBadges) break;
    const config = getConfig(mod.manifest.id, workspaceId);
    const slotWidgets = mod.manifest.widgets.filter((w) => !w.slots || w.slots.length === 0 || w.slots.includes(slot));
    const widget = slotWidgets.find((w) => !w.showWhen || evaluateModShowWhen(w.showWhen, snapshot, config));
    if (slotWidgets.length > 0 && !widget) continue;

    const badge =
      slot === 'thread-row.badge'
        ? deriveThreadBadge(mod, entityId, snapshot, widget, config, locale)
        : slot === 'workspace-row.badge'
          ? deriveWorkspaceBadge(mod, entityId, snapshot, widget, config, locale)
          : deriveAgentBadge(mod, entityId, snapshot, widget, config);
    if (badge) badges.push(badge);
  }
  if (badges.length === 0) return null;

  return (
    <span className="kite-row-decorator-badges" data-testid={`row-badges-${slot}-${entityId}`}>
      {badges.map((badge) => (
        <button
          key={badge.modId}
          type="button"
          className={`kite-row-decorator-badge kite-mod-tone--${badge.tone}`}
          data-testid={`row-badge-${slot}-${entityId}-${badge.modId}`}
          title={badge.title}
          aria-label={badge.title}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            dispatchModIntent(badge.intent, { explicitUserGesture: true, sourceModId: badge.modId, onLegacyAction: onAction });
          }}
        >
          <span className="kite-mod-pill__dot" aria-hidden="true" />
          <span className="kite-row-decorator-badge__label">{badge.label}</span>
        </button>
      ))}
    </span>
  );
};

/**
 * Native Roster Row Decorator slot (`thread-row.badge`, `workspace-row.badge`, `agent-row.badge`).
 * Checks `useRegionModsForSlot(slot)` FIRST and returns null immediately when empty (zero per-row work on default).
 */
export const RosterRowDecoratorBadges: React.FC<RosterRowDecoratorBadgesProps> = (props) => {
  const { enabledMods, getConfig } = useRegionModsForSlot(props.slot, {
    workspaceId: props.workspaceId,
    mode: props.mode,
  });
  if (enabledMods.length === 0) return null;
  return <ActiveRosterRowDecoratorBadges {...props} enabledMods={enabledMods} getConfig={getConfig} />;
};
