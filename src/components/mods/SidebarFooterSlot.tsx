import React from 'react';
import { translate, useMessages, type AppLocale } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import {
  deriveLegacyModRuntimeData, evaluateModShowWhen, resolveModToneRules,
} from '../../lib/mods/modHostContext';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { modAllowsDock } from '../../lib/mods/modRegistry';
import type {
  ActiveRegionMod, ModDataKey, ModHostSnapshot, ModIntent,
  ModRuntimeDataContext, ModTone, ModWidgetAction,
} from '../../lib/mods/modTypes';
import { useModHostSnapshot } from '../../lib/mods/useModHostSlice';
import { useRegionModsForSlot } from '../../lib/mods/useRegionMods';
import './mods.css';
import './mods-slots.css';

const MAX_FOOTER_CHIPS = 2;

export interface SidebarFooterSlotProps {
  workspaceId?: string | null;
  effectiveMode?: 'code' | 'chat';
  onAction?: (action: ModWidgetAction) => void;
}

interface FooterChip {
  modId: string;
  label: string;
  title: string;
  tone: ModTone;
  intent: ModIntent;
}

function readLegacyChipVal(
  key: ModDataKey | undefined,
  legacy: ModRuntimeDataContext,
  locale: AppLocale
): string {
  if (!key) return '';
  const map: Record<ModDataKey, string> = {
    'workspace.name': legacy.workspaceName,
    'workspace.changedCount': `${legacy.workspaceChangedCount}Δ`,
    'agents.totalCount': `${legacy.agentsTotalCount}a`,
    'agents.runningCount': translate(modsPrimaryMessages, 'footerRunCount', { count: legacy.agentsRunningCount }, locale),
    'agents.needsYouCount': translate(modsPrimaryMessages, 'badgeAskCount', { count: legacy.agentsNeedsYouCount }, locale),
    'threads.totalCount': String(legacy.threadsTotalCount),
    'threads.activeTitle': legacy.threadsActiveTitle,
    'quotas.summaryPct':
      legacy.quotasSummaryPct === null
        ? translate(modsPrimaryMessages, 'notAvailableShort', undefined, locale)
        : `${Math.round(legacy.quotasSummaryPct)}%`,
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

function deriveChip(
  mod: ActiveRegionMod,
  snapshot: ModHostSnapshot,
  legacy: ModRuntimeDataContext,
  config: Record<string, unknown>,
  locale: AppLocale,
  workspaceId?: string | null
): FooterChip | null {
  const slotWidgets = mod.manifest.widgets.filter(
    (w) => !w.slots || w.slots.length === 0 || w.slots.includes('sidebar.footer-slot')
  );
  const widget = slotWidgets.find((w) => !w.showWhen || evaluateModShowWhen(w.showWhen, snapshot, config));
  if (slotWidgets.length > 0 && !widget) return null;

  let text = readLegacyChipVal(widget?.dataKey, legacy, locale);
  let fallbackTone: ModTone = widget?.tone ?? 'neutral';
  let intent: ModIntent | undefined = widget?.intent ?? widget?.action;

  if (!text && widget?.itemsSource === 'ports') {
    const wsPorts = workspaceId
      ? snapshot.ports.filter((p) => !p.workspaceId || p.workspaceId === workspaceId)
      : snapshot.ports;
    if (wsPorts.length === 0) return null;
    text = wsPorts.length > 1 ? `:${wsPorts[0].port}+${wsPorts.length - 1}` : `:${wsPorts[0].port}`;
    fallbackTone = 'ok';
    intent = intent ?? { type: 'url.openBrowser', url: wsPorts[0].url };
  } else if (!text && widget?.itemsSource === 'quotas') {
    const pct = snapshot.quotas.lowestRemainingPct ?? snapshot.quotas.summaryPct;
    if (pct === null) return null;
    text = `${Math.round(pct)}%`;
    fallbackTone = snapshot.quotas.statusTone;
    intent = intent ?? 'panel.open:quotas';
  } else if (!text && widget?.itemsSource === 'threads') {
    const active = snapshot.threads.find((t) => t.isActive);
    if (active?.contextPct != null) {
      const pct = Math.round(active.contextPct);
      text = `${pct}%`;
      fallbackTone = pct >= 85 ? 'danger' : pct >= 65 ? 'warn' : 'ok';
    }
  } else if (!text && widget?.itemsSource === 'asks') {
    if (snapshot.asks.length === 0) return null;
    text = String(snapshot.asks.length);
    fallbackTone = 'warn';
  }

  const label = text || widget?.actionLabel || widget?.label || mod.manifest.name;
  const tone = resolveModToneRules(widget?.toneRules, snapshot, fallbackTone, config);
  const resolvedIntent: ModIntent =
    intent ?? (modAllowsDock(mod.manifest) ? { type: 'mod.openDock', modId: mod.manifest.id } : 'settings.open:customizations');

  return { modId: mod.manifest.id, label, title: `${mod.manifest.name}: ${label}`, tone, intent: resolvedIntent };
}

interface ActiveProps extends SidebarFooterSlotProps {
  enabledMods: ActiveRegionMod[];
  getConfig: (id: string, workspaceId?: string | null) => Record<string, unknown>;
}

const ActiveSidebarFooterSlot: React.FC<ActiveProps> = ({ enabledMods, getConfig, workspaceId, onAction }) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const snapshot = useModHostSnapshot();
  const legacy = deriveLegacyModRuntimeData(snapshot);
  const chips: FooterChip[] = [];

  for (const mod of enabledMods) {
    if (chips.length >= MAX_FOOTER_CHIPS) break;
    const chip = deriveChip(mod, snapshot, legacy, getConfig(mod.manifest.id, workspaceId), locale, workspaceId);
    if (chip) chips.push(chip);
  }
  if (chips.length === 0) return null;

  return (
    <div className="kite-sidebar-footer-slot" data-testid="sidebar-footer-slot" role="group" aria-label={t('sidebarFooterModsAria')}>
      {chips.map((chip) => (
        <button
          key={chip.modId}
          type="button"
          className={`kite-sidebar-footer-chip kite-mod-tone--${chip.tone}`}
          data-testid={`sidebar-footer-chip-${chip.modId}`}
          title={chip.title}
          aria-label={chip.title}
          onClick={(e) => {
            e.stopPropagation();
            dispatchModIntent(chip.intent, {
              explicitUserGesture: true,
              sourceModId: chip.modId,
              onLegacyAction: onAction,
            });
          }}
        >
          <span className="kite-mod-pill__dot" aria-hidden="true" />
          <span className="kite-sidebar-footer-chip__text">{chip.label}</span>
        </button>
      ))}
    </div>
  );
};

/**
 * Typed `sidebar.footer-slot` mounting at most 2 inline 26px micro-chips inside `SidebarFooter`.
 * Returns null (zero DOM footprint) when empty.
 */
export const SidebarFooterSlot: React.FC<SidebarFooterSlotProps> = (props) => {
  const { enabledMods, getConfig } = useRegionModsForSlot('sidebar.footer-slot', {
    workspaceId: props.workspaceId,
    mode: props.effectiveMode,
  });
  if (enabledMods.length === 0) return null;
  return <ActiveSidebarFooterSlot {...props} enabledMods={enabledMods} getConfig={getConfig} />;
};
