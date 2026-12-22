import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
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
import type {
  ActiveRegionMod,
  KiteModManifest,
  ModHostSnapshot,
  ModWidgetAction,
  ModWidgetConfig,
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
} from '../mods/DeclarativeModRenderer';
import { openInstalledModInDock, RegionModHost } from '../mods/RegionModHost';
import { TitleBarModPills } from '../mods/TitleBarModPills';
import { hasVisibleStatusBarModContent } from '../mods/WorkspaceStatusBar';

export interface StatusBarModsStripProps {
  workspaceId?: string | null;
  threadId?: string | null;
  effectiveMode?: 'code' | 'chat';
  data?: ModRuntimeDataContext;
  onAction?: (action: ModWidgetAction) => void;
  onOpenFile?: (relativePath: string, line?: number) => void;
  className?: string;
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

function renderPopoverRowBody(item: {
  title: string;
  subtitle?: string;
  meta?: string;
  tone?: string;
}) {
  return (
    <>
      <div className="kite-mod-widget__label-group">
        <span className="kite-mod-list__title">{item.title}</span>
        {item.subtitle && <span className="kite-mod-widget__sub">{item.subtitle}</span>}
      </div>
      {item.meta && (
        <span className={`kite-mod-list__meta kite-mod-tone--${item.tone ?? 'neutral'}`}>
          {item.meta}
        </span>
      )}
    </>
  );
}

export const StatusBarModsStrip: React.FC<StatusBarModsStripProps> = ({
  workspaceId = null,
  threadId = null,
  effectiveMode = 'chat',
  data,
  onAction,
  onOpenFile,
  className = '',
}) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const { enabledMods } = useRegionMods('status-bar');
  const snapshot = useModHostSnapshot();
  const liveLegacyData = useLegacyModRuntimeData();
  const resolvedData = data ?? liveLegacyData;

  const [openPopover, setOpenPopover] = useState<{
    modId: string;
    anchorRect: DOMRect;
  } | null>(null);
  const [, setResizeTick] = useState(0);
  const popoverRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);

  const visibleMods = useMemo(
    () =>
      enabledMods.filter((mod) =>
        hasVisibleStatusBarModContent(mod, snapshot, {
          workspaceId,
          effectiveMode,
          fallbackData: resolvedData,
        })
      ),
    [enabledMods, snapshot, workspaceId, effectiveMode, resolvedData]
  );

  const popoverEntries = useMemo(() => {
    const map = new Map<string, { mod: ActiveRegionMod; widget: ModWidgetConfig }>();
    for (const mod of visibleMods) {
      const config = getModConfig(mod.manifest.id, mod.manifest, workspaceId);
      const widget = findStatusBarPopoverWidget(mod.manifest, snapshot, config);
      if (widget) map.set(mod.manifest.id, { mod, widget });
    }
    return map;
  }, [visibleMods, snapshot, workspaceId]);

  const activePopoverEntry = openPopover ? (popoverEntries.get(openPopover.modId) ?? null) : null;

  useEffect(() => {
    if (openPopover && !popoverEntries.has(openPopover.modId)) setOpenPopover(null);
  }, [openPopover, popoverEntries]);

  useEffect(() => {
    if (!openPopover || typeof window === 'undefined') return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenPopover(null);
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target || popoverRef.current?.contains(target) || stripRef.current?.contains(target)) {
        return;
      }
      setOpenPopover(null);
    };

    const handleResize = () => setResizeTick((t) => t + 1);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [openPopover]);

  const handleModAction = (action: ModWidgetAction) => {
    if (onAction) {
      onAction(action);
      return;
    }
    dispatchModIntent(action, { explicitUserGesture: true });
  };

  const activePopoverItems = activePopoverEntry
    ? extractModSliceItems(
        activePopoverEntry.widget.itemsSource,
        snapshot,
        activePopoverEntry.widget.maxItems,
        locale
      )
    : [];

  const renderUpwardPopover = () => {
    if (!openPopover || !activePopoverEntry || typeof document === 'undefined') return null;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1366;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 840;
    const clampedLeft = Math.max(12, Math.min(openPopover.anchorRect.left, vw - 292));
    const bottomOffset = Math.max(32, vh - openPopover.anchorRect.top + 6);

    return createPortal(
      <div
        ref={popoverRef}
        className="kite-statusbar-mod-popover"
        role="dialog"
        aria-label={activePopoverEntry.mod.manifest.name}
        data-testid="status-bar-mod-popover"
        style={{ left: `${Math.round(clampedLeft)}px`, bottom: `${Math.round(bottomOffset)}px` }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="kite-status-bar__popover-head">
          <span className="kite-status-bar__popover-title">
            {activePopoverEntry.mod.manifest.name}
          </span>
          <div className="kite-status-bar__popover-actions">
            {modAllowsDock(activePopoverEntry.mod.manifest) && (
              <button
                type="button"
                className="kite-mod-action-btn"
                onClick={() => {
                  openInstalledModInDock(activePopoverEntry.mod.manifest.id);
                  setOpenPopover(null);
                }}
              >
                {t('openInDock')}
              </button>
            )}
            <button
              type="button"
              className="kite-status-bar__popover-close"
              aria-label={t('closePreviewAria')}
              onClick={() => setOpenPopover(null)}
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
              const resolvedItemIntent = activePopoverEntry.widget.itemAction
                ? resolveModIntentTemplate(activePopoverEntry.widget.itemAction, item.raw)
                : null;
              const rowIntent =
                resolvedItemIntent ??
                activePopoverEntry.widget.intent ??
                activePopoverEntry.widget.action;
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
                          sourceModId: activePopoverEntry.mod.manifest.id,
                          onLegacyAction: handleModAction,
                        });
                        setOpenPopover(null);
                      }}
                    >
                      {renderPopoverRowBody(item)}
                    </button>
                  ) : (
                    <div
                      className="kite-mod-list__row"
                      data-testid={`status-bar-popover-item-${idx}`}
                    >
                      {renderPopoverRowBody(item)}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>,
      document.body
    );
  };

  return (
    <div
      ref={stripRef}
      className={`kite-statusbar-mods-strip ${className}`.trim()}
      data-testid="statusbar-mods-strip"
    >
      <TitleBarModPills
        workspaceId={workspaceId}
        threadId={threadId}
        onAction={handleModAction}
        onOpenFile={onOpenFile}
        placement="top"
        surface="status-bar"
      />

      {visibleMods.length > 0 && (
        <div
          className="kite-statusbar-mods-strip__region"
          data-testid="region-mod-host-status-bar"
        >
          {visibleMods.map((mod) => {
            const popoverEntry = popoverEntries.get(mod.manifest.id);
            if (!popoverEntry) {
              return (
                <RegionModHost
                  key={mod.manifest.id}
                  region="status-bar"
                  modId={mod.manifest.id}
                  data={resolvedData}
                  onAction={handleModAction}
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
            const ModIcon = getModIconComponent(mod.manifest.iconName);
            const isOpen = openPopover?.modId === mod.manifest.id;

            return (
              <button
                key={mod.manifest.id}
                type="button"
                className={`kite-statusbar-btn kite-mod-tone--${tone}${
                  isOpen ? ' kite-statusbar-btn--active' : ''
                }`}
                aria-expanded={isOpen}
                aria-haspopup="dialog"
                data-testid={`status-bar-popover-trigger-${mod.manifest.id}`}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setOpenPopover((prev) =>
                    prev?.modId === mod.manifest.id
                      ? null
                      : { modId: mod.manifest.id, anchorRect: rect }
                  );
                }}
              >
                <ModIcon size={12} aria-hidden="true" />
                <span>{popoverEntry.widget.actionLabel ?? popoverEntry.widget.label}</span>
                <span className="kite-statusbar-tabular">{items.length}</span>
              </button>
            );
          })}
        </div>
      )}

      {renderUpwardPopover()}
    </div>
  );
};
