import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, X } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import {
  evaluateModShowWhen,
  resolveModToneRules,
} from '../../lib/mods/modHostContext';
import {
  dispatchModIntent,
  resolveModIntentTemplate,
} from '../../lib/mods/modIntentDispatcher';
import { modAllowsDock } from '../../lib/mods/modRegistry';
import { hasModRenderer } from '../../lib/mods/modRendererRegistry';
import { getModConfig } from '../../lib/mods/modRuntime';
import {
  matchesExtensionSlot,
  type ActiveRegionMod,
  type KiteModManifest,
  type ModHostSnapshot,
  type ModWidgetAction,
  type ModWidgetConfig,
} from '../../lib/mods/modTypes';
import {
  useLegacyModRuntimeData,
  useModHostSnapshot,
} from '../../lib/mods/useModHostSlice';
import { useRegionMods } from '../../lib/mods/useRegionMods';
import {
  extractModSliceItems,
  getModIconComponent,
  type ModRuntimeDataContext,
} from './DeclarativeModRenderer';
import { openInstalledModInDock, RegionModHost } from './RegionModHost';
import './mods.css';

export const WORKSPACE_STATUS_BAR_HEIGHT_PX = 28;

export interface StatusBarModVisibilityOptions {
  workspaceId?: string | null;
  effectiveMode?: 'code' | 'chat';
  fallbackData?: ModRuntimeDataContext;
}

function resolveSnapshotForVisibility(
  snapshot: ModHostSnapshot,
  fallbackData?: ModRuntimeDataContext
): ModHostSnapshot {
  if (
    !fallbackData ||
    snapshot.asks.length > 0 ||
    snapshot.agents.length > 0 ||
    snapshot.ports.length > 0 ||
    snapshot.quotas.updatedAtMs !== 0 ||
    snapshot.session.startedAtMs !== 0
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    agents: Array.from({ length: Math.max(0, fallbackData.agentsNeedsYouCount) }, (_, idx) => ({
      id: `fallback-needs-you-${idx}`,
      name: `Agent ${idx + 1}`,
      status: 'needs-you' as const,
    })),
  };
}

/**
 * Evaluates whether a status-bar mod actually produces visible content right now,
 * respecting conditional custom renderers (`approvals-triage`, `show`, `local-ports-watcher`)
 * and declarative widget `showWhen` predicates (e.g., `agent-pulse`).
 */
export function hasVisibleStatusBarModContent(
  mod: ActiveRegionMod,
  snapshot: ModHostSnapshot,
  options?: StatusBarModVisibilityOptions
): boolean {
  const { manifest } = mod;
  const effectiveSnapshot = resolveSnapshotForVisibility(snapshot, options?.fallbackData);
  const config = getModConfig(manifest.id, manifest, options?.workspaceId);

  if (manifest.id === 'approvals-triage') {
    const showShowQuestions = config?.showShowQuestions !== false;
    const visibleAsks = showShowQuestions
      ? effectiveSnapshot.asks
      : effectiveSnapshot.asks.filter((item) => item.kind !== 'show-question');
    return visibleAsks.length > 0;
  }

  if (manifest.id === 'show') {
    if (options?.effectiveMode === 'code') return false;
    return effectiveSnapshot.asks.some((item) => item.kind === 'show-question');
  }

  if (manifest.id === 'local-ports-watcher') {
    const workspaceOnly = config?.workspaceOnly === true;
    const visiblePorts =
      workspaceOnly && options?.workspaceId
        ? effectiveSnapshot.ports.filter(
            (port) => !port.workspaceId || port.workspaceId === options.workspaceId
          )
        : effectiveSnapshot.ports;
    return visiblePorts.length > 0;
  }

  if (hasModRenderer(manifest.id, 'status-bar') || manifest.runtimeKind !== 'declarative') {
    return true;
  }

  if (manifest.widgets.length === 0) {
    return false;
  }

  return manifest.widgets.some((widget) => {
    if (widget.compactInStatusBar === false) return false;
    if (widget.slots && widget.slots.length > 0) {
      const matchesSlot = widget.slots.some((candidate) =>
        matchesExtensionSlot(candidate, 'status-bar')
      );
      if (!matchesSlot) return false;
    }
    if (widget.showWhen && !evaluateModShowWhen(widget.showWhen, effectiveSnapshot, config)) {
      return false;
    }
    return true;
  });
}

export function countVisibleStatusBarMods(
  mods: readonly ActiveRegionMod[],
  snapshot: ModHostSnapshot,
  options?: StatusBarModVisibilityOptions
): number {
  let count = 0;
  for (const mod of mods) {
    if (hasVisibleStatusBarModContent(mod, snapshot, options)) {
      count += 1;
    }
  }
  return count;
}

export function resolveStatusBarMounted(
  statusBarVisibleByLayout: boolean,
  visibleStatusBarModCount: number
): boolean {
  return statusBarVisibleByLayout || visibleStatusBarModCount > 0;
}

export function computeToastBottomOffset(options: {
  isVoiceSessionRunning: boolean;
  isStatusBarMounted: boolean;
}): number {
  const baseBottom = options.isVoiceSessionRunning ? 108 : 20;
  return baseBottom + (options.isStatusBarMounted ? WORKSPACE_STATUS_BAR_HEIGHT_PX : 0);
}

export function shouldTickSessionElapsed(options: {
  isStatusBarMounted: boolean;
  hasAnyEnabledMod: boolean;
}): boolean {
  return options.isStatusBarMounted || options.hasAnyEnabledMod;
}

export interface WorkspaceStatusBarProps {
  data?: ModRuntimeDataContext;
  onAction: (action: ModWidgetAction) => void;
  activeLayoutName: string;
  activeLayoutId: string;
  statusBarVisibleByLayout: boolean;
  workspaceId?: string | null;
  effectiveMode?: 'code' | 'chat';
}

function findStatusBarPopoverWidget(
  manifest: KiteModManifest,
  snapshot: ModHostSnapshot,
  config?: Record<string, unknown>
): ModWidgetConfig | null {
  if (manifest.runtimeKind !== 'declarative') return null;
  if (hasModRenderer(manifest.id, 'status-bar')) return null;
  for (const widget of manifest.widgets) {
    if (widget.kind !== 'item-list' || !widget.itemsSource) continue;
    if (widget.compactInStatusBar === false) continue;
    if (widget.showWhen && !evaluateModShowWhen(widget.showWhen, snapshot, config)) {
      continue;
    }
    return widget;
  }
  return null;
}

/**
 * Bottom 28px status bar hosting enabled status-bar mods (with @container progressive
 * shedding and optional item-list click popovers) and active layout badge.
 * Returns null on default layout when no status-bar mods are active (zero pixel drift).
 */
export const WorkspaceStatusBar: React.FC<WorkspaceStatusBarProps> = ({
  data,
  onAction,
  activeLayoutName,
  activeLayoutId,
  statusBarVisibleByLayout,
  workspaceId,
  effectiveMode,
}) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const { enabledMods } = useRegionMods('status-bar');
  const snapshot = useModHostSnapshot();
  const liveLegacyData = useLegacyModRuntimeData();
  const resolvedData = data ?? liveLegacyData;

  const [openPopoverModId, setOpenPopoverModId] = useState<string | null>(null);
  const footerRef = useRef<HTMLElement | null>(null);

  const visibleMods = useMemo(
    () =>
      enabledMods.filter((mod) =>
        hasVisibleStatusBarModContent(mod, snapshot, {
          workspaceId,
          effectiveMode,
          fallbackData: data,
        })
      ),
    [enabledMods, snapshot, workspaceId, effectiveMode, data]
  );

  const popoverEntries = useMemo(() => {
    const map = new Map<string, { mod: ActiveRegionMod; widget: ModWidgetConfig }>();
    for (const mod of visibleMods) {
      const config = getModConfig(mod.manifest.id, mod.manifest, workspaceId);
      const widget = findStatusBarPopoverWidget(mod.manifest, snapshot, config);
      if (widget) {
        map.set(mod.manifest.id, { mod, widget });
      }
    }
    return map;
  }, [visibleMods, snapshot, workspaceId]);

  const activePopover = openPopoverModId ? (popoverEntries.get(openPopoverModId) ?? null) : null;

  useEffect(() => {
    if (openPopoverModId && !popoverEntries.has(openPopoverModId)) {
      setOpenPopoverModId(null);
    }
  }, [openPopoverModId, popoverEntries]);

  useEffect(() => {
    if (!openPopoverModId || typeof window === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenPopoverModId(null);
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (footerRef.current && target && !footerRef.current.contains(target)) {
        setOpenPopoverModId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
    };
  }, [openPopoverModId]);

  if (!resolveStatusBarMounted(statusBarVisibleByLayout, visibleMods.length)) {
    return null;
  }

  const hasAnyPopoverMod = popoverEntries.size > 0;
  const activePopoverItems = activePopover
    ? extractModSliceItems(
        activePopover.widget.itemsSource,
        snapshot,
        activePopover.widget.maxItems,
        locale
      )
    : [];

  return (
    <footer
      ref={footerRef}
      className="kite-status-bar"
      data-testid="workspace-status-bar"
      data-active-layout={activeLayoutId}
      aria-label={t('workspaceStatusBarAria')}
    >
      <div className="kite-status-bar__mods">
        {visibleMods.length > 0 ? (
          hasAnyPopoverMod ? (
            <div
              className="kite-region-mod-host kite-region-mod-host--status-bar"
              data-testid="region-mod-host-status-bar"
            >
              {visibleMods.map((mod, idx) => {
                const popoverEntry = popoverEntries.get(mod.manifest.id);
                if (!popoverEntry) {
                  return (
                    <RegionModHost
                      key={mod.manifest.id}
                      region="status-bar"
                      modId={mod.manifest.id}
                      data={resolvedData}
                      onAction={onAction}
                      workspaceId={workspaceId}
                    />
                  );
                }

                const config = getModConfig(mod.manifest.id, mod.manifest, workspaceId);
                const items = extractModSliceItems(
                  popoverEntry.widget.itemsSource,
                  snapshot,
                  popoverEntry.widget.maxItems,
                  locale
                );
                const tone = resolveModToneRules(
                  popoverEntry.widget.toneRules,
                  snapshot,
                  popoverEntry.widget.tone ?? 'neutral',
                  config
                );
                const Icon = getModIconComponent(mod.manifest.iconName);
                const isOpen = openPopoverModId === mod.manifest.id;
                const shedTier = idx === 0 ? 'high' : idx === 1 ? 'medium' : 'low';

                return (
                  <div
                    key={mod.manifest.id}
                    className="kite-mod-statusbar-strip"
                    data-testid={`declarative-mod-${mod.manifest.id}`}
                    data-mod-region="status-bar"
                    data-mod-runtime={mod.manifest.runtimeKind}
                  >
                    <button
                      type="button"
                      className={`kite-mod-statusbar-chip kite-statusbar-shed--${shedTier} kite-mod-tone--${tone}${
                        isOpen ? ' kite-mod-statusbar-chip--active' : ''
                      }`}
                      aria-expanded={isOpen}
                      aria-haspopup="dialog"
                      data-testid={`status-bar-popover-trigger-${mod.manifest.id}`}
                      onClick={() =>
                        setOpenPopoverModId((prev) =>
                          prev === mod.manifest.id ? null : mod.manifest.id
                        )
                      }
                    >
                      <Icon size={12} aria-hidden="true" />
                      <span>{popoverEntry.widget.actionLabel ?? popoverEntry.widget.label}</span>
                      <span className="kite-mod-statusbar-chip__val">{items.length}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <RegionModHost
              region="status-bar"
              data={resolvedData}
              onAction={onAction}
              workspaceId={workspaceId}
            />
          )
        ) : (
          <div className="kite-mod-statusbar-strip" data-testid="status-bar-baseline-telemetry">
            <span className="kite-mod-statusbar-chip kite-statusbar-shed--high">
              <span>{resolvedData.workspaceName || t('workspaceFallback')}</span>
              {resolvedData.workspaceChangedCount > 0 && (
                <span className="kite-mod-statusbar-chip__val">
                  {t('statusBarChangedCount', { count: resolvedData.workspaceChangedCount })}
                </span>
              )}
            </span>
            {resolvedData.agentsRunningCount > 0 && (
              <span className="kite-mod-statusbar-chip kite-statusbar-shed--high kite-mod-tone--ok">
                <span className="kite-mod-pill__dot" aria-hidden="true" />
                <span>{t('statusBarRunningCount', { count: resolvedData.agentsRunningCount })}</span>
              </span>
            )}
            <span className="kite-mod-statusbar-chip kite-statusbar-shed--medium">
              <span>{resolvedData.sessionElapsedLabel || '0m'}</span>
            </span>
          </div>
        )}
      </div>

      <div className="kite-status-bar__meta">
        <button
          type="button"
          className="kite-mod-statusbar-chip"
          data-testid="workspace-status-bar-layout-pill"
          onClick={() => onAction('settings.open:customizations')}
          title={t('statusBarOpenCustomizationsTitle')}
        >
          <LayoutGrid size={12} aria-hidden="true" />
          <span className="kite-status-bar__layout-label">{activeLayoutName}</span>
        </button>
      </div>

      {activePopover && (
        <div
          className="kite-status-bar__popover"
          role="dialog"
          aria-label={activePopover.mod.manifest.name}
          data-testid="status-bar-mod-popover"
        >
          <div className="kite-status-bar__popover-head">
            <span className="kite-status-bar__popover-title">
              {activePopover.mod.manifest.name}
            </span>
            <div className="kite-status-bar__popover-actions">
              {modAllowsDock(activePopover.mod.manifest) && (
                <button
                  type="button"
                  className="kite-mod-action-btn"
                  onClick={() => {
                    openInstalledModInDock(activePopover.mod.manifest.id);
                    setOpenPopoverModId(null);
                  }}
                >
                  {t('openInDock')}
                </button>
              )}
              <button
                type="button"
                className="kite-status-bar__popover-close"
                aria-label={t('closePreviewAria')}
                onClick={() => setOpenPopoverModId(null)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          {activePopoverItems.length === 0 ? (
            <div className="kite-mod-list__empty">{t('noActiveItems')}</div>
          ) : (
            <ul className="kite-status-bar__popover-list">
              {activePopoverItems.map((item, idx) => {
                const resolvedItemIntent = activePopover.widget.itemAction
                  ? resolveModIntentTemplate(activePopover.widget.itemAction, item.raw)
                  : null;
                const rowIntent =
                  resolvedItemIntent ??
                  activePopover.widget.intent ??
                  activePopover.widget.action;
                return (
                  <li key={`${item.key}-${idx}`} className="kite-mod-list__li">
                    {rowIntent ? (
                      <button
                        type="button"
                        className="kite-mod-list__row kite-mod-list__row--interactive"
                        data-testid={`status-bar-popover-item-${idx}`}
                        onClick={() => {
                          dispatchModIntent(rowIntent, {
                            explicitUserGesture: true,
                            sourceModId: activePopover.mod.manifest.id,
                            onLegacyAction: onAction,
                          });
                          setOpenPopoverModId(null);
                        }}
                      >
                        <div className="kite-mod-widget__label-group">
                          <span className="kite-mod-list__title">{item.title}</span>
                          {item.subtitle && (
                            <span className="kite-mod-widget__sub">{item.subtitle}</span>
                          )}
                        </div>
                        {item.meta && (
                          <span
                            className={`kite-mod-list__meta kite-mod-tone--${item.tone ?? 'neutral'}`}
                          >
                            {item.meta}
                          </span>
                        )}
                      </button>
                    ) : (
                      <div
                        className="kite-mod-list__row"
                        data-testid={`status-bar-popover-item-${idx}`}
                      >
                        <div className="kite-mod-widget__label-group">
                          <span className="kite-mod-list__title">{item.title}</span>
                          {item.subtitle && (
                            <span className="kite-mod-widget__sub">{item.subtitle}</span>
                          )}
                        </div>
                        {item.meta && (
                          <span
                            className={`kite-mod-list__meta kite-mod-tone--${item.tone ?? 'neutral'}`}
                          >
                            {item.meta}
                          </span>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </footer>
  );
};
