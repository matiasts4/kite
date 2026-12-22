import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Puzzle } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { reorderRegionMod } from '../../lib/mods/modRuntime';
import type { ActiveRegionMod, ModWidgetAction } from '../../lib/mods/modTypes';
import { useLegacyModRuntimeData, useModHostSlice } from '../../lib/mods/useModHostSlice';
import { useRegionModsForSlot } from '../../lib/mods/useRegionMods';
import { useThreadShowViews } from '../../lib/show/showStore';
import { countPendingQuestions, type ShowViewSpec } from '../../lib/show/types';
import type { ModRuntimeDataContext } from './DeclarativeModRenderer';
import { RegionModHost } from './RegionModHost';
import './mods.css';
import './mods-slots.css';

export const SIDEBAR_MOD_STRIP_COLLAPSED_STORAGE_KEY = 'kite.sidebarModStrip.collapsed.v1';

function readPersistedCollapsed(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(SIDEBAR_MOD_STRIP_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistCollapsed(collapsed: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (collapsed) {
      window.localStorage.setItem(SIDEBAR_MOD_STRIP_COLLAPSED_STORAGE_KEY, 'true');
    } else {
      window.localStorage.removeItem(SIDEBAR_MOD_STRIP_COLLAPSED_STORAGE_KEY);
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export interface SidebarModStripProps {
  data?: ModRuntimeDataContext;
  onAction?: (action: ModWidgetAction) => void;
  workspaceId?: string | null;
  threadId?: string | null;
  onOpenFile?: (relativePath: string) => void;
  effectiveMode?: 'code' | 'chat';
}

interface SidebarModStripBodyProps {
  visibleMods: ActiveRegionMod[];
  data?: ModRuntimeDataContext;
  onAction?: (action: ModWidgetAction) => void;
  workspaceId?: string | null;
  threadId?: string | null;
  onOpenFile?: (relativePath: string) => void;
  effectiveMode?: 'code' | 'chat';
  showViews: readonly ShowViewSpec[];
}

const SidebarModStripBody: React.FC<SidebarModStripBodyProps> = ({
  visibleMods,
  data,
  onAction,
  workspaceId,
  threadId,
  onOpenFile,
  effectiveMode,
  showViews,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const derivedData = useLegacyModRuntimeData();
  const resolvedData = data ?? derivedData;
  const resolvedAction =
    onAction ??
    ((action: ModWidgetAction) => {
      dispatchModIntent(action, {
        explicitUserGesture: true,
        sourceModId: 'sidebar-mod-dock',
      });
    });

  return (
    <div className="kite-sidebar-mod-strip__list" data-testid="sidebar-mod-strip-list">
      {visibleMods.map((mod, index) => {
        const canMoveUp = index > 0;
        const canMoveDown = index < visibleMods.length - 1;
        return (
          <div
            key={mod.manifest.id}
            className="kite-sidebar-mod-item"
            data-testid={`sidebar-mod-item-${mod.manifest.id}`}
            data-mod-id={mod.manifest.id}
          >
            {visibleMods.length > 1 && (
              <div
                className="kite-sidebar-mod-item__reorder"
                role="group"
                aria-label={t('reorderModAria', { name: mod.manifest.name })}
              >
                <button
                  type="button"
                  className="kite-sidebar-mod-item__reorder-btn"
                  aria-label={t('moveModUp', { name: mod.manifest.name })}
                  title={t('moveModUp', { name: mod.manifest.name })}
                  data-testid={`sidebar-mod-move-up-${mod.manifest.id}`}
                  disabled={!canMoveUp}
                  onClick={() => reorderRegionMod('sidebar', mod.manifest.id, 'up')}
                >
                  <ArrowUp size={11} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="kite-sidebar-mod-item__reorder-btn"
                  aria-label={t('moveModDown', { name: mod.manifest.name })}
                  title={t('moveModDown', { name: mod.manifest.name })}
                  data-testid={`sidebar-mod-move-down-${mod.manifest.id}`}
                  disabled={!canMoveDown}
                  onClick={() => reorderRegionMod('sidebar', mod.manifest.id, 'down')}
                >
                  <ArrowDown size={11} aria-hidden="true" />
                </button>
              </div>
            )}
            <RegionModHost
              region="sidebar"
              modId={mod.manifest.id}
              data={resolvedData}
              onAction={resolvedAction}
              workspaceId={workspaceId}
              threadId={threadId}
              onOpenFile={onOpenFile}
              effectiveMode={effectiveMode}
              prefetchedShowViews={mod.manifest.id === 'show' ? showViews : undefined}
            />
          </div>
        );
      })}
    </div>
  );
};

/**
 * Collapsible Sidebar `sidebar.mod-dock` section (bridged with `'sidebar'`).
 * Returns null when no sidebar mods are enabled or all mounted widgets collapse to empty.
 */
export const SidebarModStrip: React.FC<SidebarModStripProps> = ({
  data,
  onAction,
  workspaceId,
  threadId,
  onOpenFile,
  effectiveMode,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const { enabledMods } = useRegionModsForSlot('sidebar.mod-dock', {
    workspaceId,
    mode: effectiveMode,
  });
  const asks = useModHostSlice('asks');
  const ports = useModHostSlice('ports');
  const [collapsed, setCollapsed] = useState<boolean>(readPersistedCollapsed);

  const hasShowMod = enabledMods.some((mod) => mod.manifest.id === 'show');
  const { views: showViews } = useThreadShowViews(
    hasShowMod && effectiveMode !== 'code' ? threadId : null
  );
  const showHasContent = useMemo(
    () =>
      effectiveMode !== 'code' &&
      (showViews.length > 0 || countPendingQuestions(showViews) > 0),
    [effectiveMode, showViews]
  );

  const visibleMods = useMemo(
    () =>
      enabledMods.filter((mod) => {
        if (mod.manifest.id === 'show') {
          return showHasContent;
        }
        if (mod.manifest.id === 'approvals-triage') {
          return asks.length > 0;
        }
        if (mod.manifest.id === 'local-ports-watcher') {
          return ports.length > 0;
        }
        return true;
      }),
    [asks.length, enabledMods, ports.length, showHasContent]
  );

  if (visibleMods.length === 0) {
    return null;
  }

  const handleToggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      persistCollapsed(next);
      return next;
    });
  };

  const handleExploreMods = () => {
    try {
      window.sessionStorage?.setItem('kite.gallery.initialPillar', 'mods');
      window.sessionStorage?.setItem('kite.gallery.initialSubTab', 'gallery');
    } catch {
      // sessionStorage may be unavailable; the dispatched settings intent still routes cleanly.
    }
    dispatchModIntent('settings.open:customizations', {
      explicitUserGesture: true,
      sourceModId: 'sidebar-mod-dock',
      onLegacyAction: onAction,
    });
  };

  return (
    <section
      className="kite-sidebar-mod-strip"
      data-testid="sidebar-mod-strip"
      aria-label={t('activeMods')}
    >
      <div className="kite-sidebar-mod-strip__header-row">
        <button
          type="button"
          className="kite-sidebar-mod-strip__header"
          aria-expanded={!collapsed}
          onClick={handleToggleCollapse}
          data-testid="sidebar-mod-strip-toggle"
        >
          <span className="kite-sidebar-mod-strip__title">
            {collapsed ? (
              <ChevronRight size={12} aria-hidden="true" />
            ) : (
              <ChevronDown size={12} aria-hidden="true" />
            )}
            <Puzzle size={12} aria-hidden="true" />
            <span>{t('activeMods')}</span>
          </span>
          <span className="kite-sidebar-mod-strip__count">{visibleMods.length}</span>
        </button>

        <button
          type="button"
          className="kite-sidebar-mod-strip__add-btn"
          title={t('exploreMods')}
          aria-label={t('exploreMods')}
          data-testid="sidebar-mod-strip-explore"
          onClick={handleExploreMods}
        >
          <Plus size={12} aria-hidden="true" />
        </button>
      </div>

      {!collapsed && (
        <SidebarModStripBody
          visibleMods={visibleMods}
          data={data}
          onAction={onAction}
          workspaceId={workspaceId}
          threadId={threadId}
          onOpenFile={onOpenFile}
          effectiveMode={effectiveMode}
          showViews={showViews}
        />
      )}
    </section>
  );
};
