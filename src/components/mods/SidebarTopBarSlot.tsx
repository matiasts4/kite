import React from 'react';
import {
  Activity, ChevronRight, FolderGit2, Gauge, GitCompareArrows,
  ListTodo, Puzzle, Radar, Sparkles, Timer, type LucideIcon,
} from 'lucide-react';
import { useLocale } from '../../lib/i18n';
import {
  deriveLegacyModRuntimeData, evaluateModShowWhen, resolveModToneRules,
} from '../../lib/mods/modHostContext';
import { dispatchModIntent, resolveModIntentTemplate } from '../../lib/mods/modIntentDispatcher';
import { getLocalizedModName, getLocalizedModWidgetCopy } from '../../lib/mods/modLocalization';
import { modAllowsDock } from '../../lib/mods/modRegistry';
import type {
  ActiveRegionMod, ModDataKey, ModDataSliceKey, ModHostSnapshot,
  ModIconName, ModIntent, ModRuntimeDataContext, ModWidgetAction, ModWidgetConfig,
} from '../../lib/mods/modTypes';
import { useModHostSnapshot } from '../../lib/mods/useModHostSlice';
import { useRegionModsForSlot } from '../../lib/mods/useRegionMods';
import './mods.css';
import './mods-slots.css';

export interface SidebarTopBarSlotProps {
  workspaceId?: string | null;
  effectiveMode?: 'code' | 'chat';
  onAction?: (action: ModWidgetAction) => void;
}

const SLOT_ICONS: Partial<Record<ModIconName, LucideIcon>> = {
  activity: Activity, radar: Radar, 'git-diff': GitCompareArrows, gauge: Gauge,
  sparkles: Sparkles, timer: Timer, 'folder-git': FolderGit2, 'list-todo': ListTodo, puzzle: Puzzle,
};

function readKeyVal(key: ModDataKey | undefined, legacy: ModRuntimeDataContext): string {
  if (!key) return '';
  const map: Record<ModDataKey, string> = {
    'workspace.name': legacy.workspaceName,
    'workspace.changedCount': String(legacy.workspaceChangedCount),
    'agents.totalCount': String(legacy.agentsTotalCount),
    'agents.runningCount': String(legacy.agentsRunningCount),
    'agents.needsYouCount': String(legacy.agentsNeedsYouCount),
    'threads.totalCount': String(legacy.threadsTotalCount),
    'threads.activeTitle': legacy.threadsActiveTitle,
    'quotas.summaryPct': legacy.quotasSummaryPct === null ? '' : `${Math.round(legacy.quotasSummaryPct)}%`,
    'quotas.statusTone': legacy.quotasStatusTone,
    'quotas.activeLabel': legacy.quotasActiveLabel,
    'tasks.pendingCount': String(legacy.tasksPendingCount),
    'tasks.inProgressCount': String(legacy.tasksInProgressCount),
    'tasks.completedCount': String(legacy.tasksCompletedCount),
    'session.elapsedLabel': legacy.sessionElapsedLabel,
    'skills.totalCount': String(legacy.skillsTotalCount),
    'mcp.readyCount': String(legacy.mcpReadyCount ?? 0),
    'mcp.totalCount': String(legacy.mcpTotalCount ?? 0),
    'context.occupancyPct': `${Math.round(legacy.contextOccupancyPct ?? 0)}%`,
    'context.savedPct': `${Math.round(legacy.contextSavedPct ?? 0)}%`,
  };
  return map[key];
}

function readSliceVal(slice: ModDataSliceKey | undefined, snapshot: ModHostSnapshot): string {
  if (!slice) return '';
  switch (slice) {
    case 'asks': return String(snapshot.asks.length);
    case 'agents': return String(snapshot.agents.length);
    case 'threads': return String(snapshot.threads.length);
    case 'oddSpecs': return String(snapshot.oddSpecs.length);
    case 'ports': return String(snapshot.ports.length);
    case 'skills': return String(snapshot.skills.length);
    case 'tasks': return String(snapshot.tasks.pendingCount + snapshot.tasks.inProgressCount);
    case 'git': return String(snapshot.git.changedCount);
    case 'quotas':
      return snapshot.quotas.lowestRemainingPct === null ? '' : `${Math.round(snapshot.quotas.lowestRemainingPct)}%`;
    case 'session': return snapshot.session.elapsedLabel;
    case 'mcp': return `${snapshot.mcp.readyCount}/${snapshot.mcp.totalCount}`;
    case 'context': return `${Math.round(snapshot.context.occupancyPct)}%`;
  }
}

function resolveTopBarIntent(mod: ActiveRegionMod, widget: ModWidgetConfig | undefined, snapshot: ModHostSnapshot): ModIntent {
  if (widget?.intent) return widget.intent;
  if (widget?.action) return widget.action;
  if (widget?.itemAction && widget.itemsSource === 'asks' && snapshot.asks[0]) {
    const resolved = resolveModIntentTemplate(widget.itemAction, snapshot.asks[0] as unknown as Record<string, unknown>);
    if (resolved) return resolved;
  }
  return modAllowsDock(mod.manifest) ? { type: 'mod.openDock', modId: mod.manifest.id } : 'panel.open:agents';
}

interface ActiveProps extends SidebarTopBarSlotProps {
  enabledMods: ActiveRegionMod[];
  getConfig: (id: string, workspaceId?: string | null) => Record<string, unknown>;
}

const ActiveSidebarTopBarSlot: React.FC<ActiveProps> = ({ enabledMods, getConfig, workspaceId, onAction }) => {
  const [locale] = useLocale();
  const snapshot = useModHostSnapshot();
  const legacy = deriveLegacyModRuntimeData(snapshot);
  let picked: { mod: ActiveRegionMod; widget?: ModWidgetConfig; config: Record<string, unknown> } | null = null;

  for (const mod of enabledMods) {
    const config = getConfig(mod.manifest.id, workspaceId);
    const slotWidgets = mod.manifest.widgets.filter(
      (w) => !w.slots || w.slots.length === 0 || w.slots.includes('sidebar.top-bar')
    );
    if (slotWidgets.length === 0) {
      if (mod.manifest.widgets.length === 0) {
        picked = { mod, config };
        break;
      }
      continue;
    }
    const visibleWidget = slotWidgets.find(
      (w) => !w.showWhen || evaluateModShowWhen(w.showWhen, snapshot, config)
    );
    if (visibleWidget) {
      picked = { mod, widget: visibleWidget, config };
      break;
    }
  }

  if (!picked) return null;

  const { mod, widget, config } = picked;
  const Icon = SLOT_ICONS[mod.manifest.iconName] ?? Puzzle;
  const localizedModName = getLocalizedModName(mod.manifest.id, mod.manifest.name, locale);
  const widgetCopy = widget
    ? getLocalizedModWidgetCopy(mod.manifest.id, widget.id, widget.label, widget.actionLabel, locale)
    : null;
  const label = widgetCopy?.label || localizedModName;
  const actionLabel = widgetCopy?.actionLabel;
  const value = readKeyVal(widget?.dataKey, legacy) || readSliceVal(widget?.itemsSource, snapshot);
  const tone = resolveModToneRules(widget?.toneRules, snapshot, widget?.tone ?? 'accent', config);
  const intent = resolveTopBarIntent(mod, widget, snapshot);

  return (
    <div className="kite-sidebar-top-bar-slot" data-testid="sidebar-top-bar-slot" data-mod-id={mod.manifest.id}>
      <button
        type="button"
        className={`kite-sidebar-top-bar-strip kite-mod-tone--${tone}`}
        data-testid={`sidebar-top-bar-strip-${mod.manifest.id}`}
        title={value ? `${label}: ${value}` : label}
        onClick={() => {
          dispatchModIntent(intent, {
            explicitUserGesture: true,
            sourceModId: mod.manifest.id,
            onLegacyAction: onAction,
          });
        }}
      >
        <span className="kite-sidebar-top-bar-strip__lead">
          <span className="kite-mod-pill__dot" aria-hidden="true" />
          <span className="kite-sidebar-top-bar-strip__icon" aria-hidden="true">
            <Icon size={12} />
          </span>
          <span className="kite-sidebar-top-bar-strip__label">{label}</span>
        </span>
        <span className="kite-sidebar-top-bar-strip__tail">
          {value && <span className="kite-sidebar-top-bar-strip__value">{value}</span>}
          {actionLabel ? (
            <span className="kite-sidebar-top-bar-strip__action">{actionLabel}</span>
          ) : (
            <ChevronRight size={12} aria-hidden="true" />
          )}
        </span>
      </button>
    </div>
  );
};

/**
 * Typed `sidebar.top-bar` slot mounting at most 1 compact 28px strip above the roster.
 * Strictly returns null (0px DOM height) when empty or when `showWhen` evaluates false.
 */
export const SidebarTopBarSlot: React.FC<SidebarTopBarSlotProps> = (props) => {
  const { enabledMods, getConfig } = useRegionModsForSlot('sidebar.top-bar', {
    workspaceId: props.workspaceId,
    mode: props.effectiveMode,
  });
  if (enabledMods.length === 0) return null;
  return <ActiveSidebarTopBarSlot {...props} enabledMods={enabledMods} getConfig={getConfig} />;
};
