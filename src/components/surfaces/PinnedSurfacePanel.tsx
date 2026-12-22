import React, { useCallback, useEffect, useMemo } from 'react';
import { X } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import type { ShowViewSpec } from '../../lib/show/types';
import type { SurfaceSnapshot } from '../../lib/surfaces/types';
import { viewSpecToSurfaceSnapshot } from '../../lib/surfaces/surfaceWireAdapter';
import { SurfaceKindIconView } from './surfaceIconMap';
import { renderSurfaceByKind, snapshotToShowViewSpec } from './InlineSurfaceEntry';
import './surfaces.css';

function resolveSurfaceSnapshot(
  surfaceId: string,
  liveViews: readonly ShowViewSpec[],
  fallbackSnapshots?: ReadonlyMap<string, SurfaceSnapshot>
): { snapshot: SurfaceSnapshot | null; liveView: ShowViewSpec | null } {
  const liveView = liveViews.find((v) => v.pane === surfaceId) ?? null;
  if (liveView) {
    const snap = viewSpecToSurfaceSnapshot(liveView);
    if (snap) return { snapshot: snap, liveView };
  }
  const fallback = fallbackSnapshots?.get(surfaceId) ?? null;
  return { snapshot: fallback, liveView };
}

export interface PinnedSurfacePanelProps {
  threadId: string;
  workspaceId?: string | null;
  workspacePath?: string | null;
  pinnedIds: readonly string[];
  activePinnedId: string | null;
  liveViews: readonly ShowViewSpec[];
  fallbackSnapshots?: ReadonlyMap<string, SurfaceSnapshot>;
  onSelectPinned: (surfaceId: string) => void;
  onUnpin: (surfaceId: string) => void;
  onExpand: (surfaceId: string) => void;
  onViewUpdated?: (view: ShowViewSpec) => void;
}

/** Optional side panel rendered beside `.chat-thread-main` when one or more surfaces are pinned. */
export const PinnedSurfacePanel: React.FC<PinnedSurfacePanelProps> = ({
  workspaceId = null,
  workspacePath = null,
  pinnedIds,
  activePinnedId,
  liveViews,
  fallbackSnapshots,
  onSelectPinned,
  onUnpin,
  onExpand,
  onViewUpdated,
}) => {
  const { t } = useMessages(surfacesMessages);

  const resolvedTabs = useMemo(
    () =>
      pinnedIds.map((id) => ({
        id,
        ...resolveSurfaceSnapshot(id, liveViews, fallbackSnapshots),
      })),
    [fallbackSnapshots, liveViews, pinnedIds]
  );

  const activeTab = useMemo(() => {
    if (resolvedTabs.length === 0) return null;
    return (
      resolvedTabs.find((tab) => tab.id === activePinnedId) ??
      resolvedTabs[0] ??
      null
    );
  }, [activePinnedId, resolvedTabs]);

  const handleSnapshotUpdated = useCallback(
    (next: SurfaceSnapshot) => {
      if (!onViewUpdated) return;
      onViewUpdated(snapshotToShowViewSpec(next, activeTab?.liveView));
    },
    [activeTab?.liveView, onViewUpdated]
  );

  if (pinnedIds.length === 0) return null;

  return (
    <aside
      className="ks-pinned-panel"
      data-testid="pinned-surface-panel"
      aria-label={t('pinnedPanelTitle')}
    >
      <div className="ks-pinned-panel__tabs" role="tablist" aria-label={t('pinnedPanelTitle')}>
        {resolvedTabs.map((tab) => {
          const isActive = activeTab?.id === tab.id;
          const label = tab.snapshot?.title ?? tab.id;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              tabIndex={0}
              className={`ks-pinned-tab${isActive ? ' ks-pinned-tab--active' : ''}`}
              data-testid={`pinned-tab-${tab.id}`}
              onClick={() => onSelectPinned(tab.id)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  onSelectPinned(tab.id);
                }
              }}
            >
              <SurfaceKindIconView kind={tab.snapshot?.kind ?? 'diagram'} size={12} />
              <span className="ks-pinned-tab__label" title={label}>
                {label}
              </span>
              <button
                type="button"
                className="ks-icon-btn"
                title={t('unpin')}
                aria-label={`${t('unpin')} ${label}`}
                data-testid={`pinned-tab-unpin-${tab.id}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onUnpin(tab.id);
                }}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      <div className="ks-pinned-panel__body">
        {activeTab?.snapshot
          ? renderSurfaceByKind({
              snapshot: activeTab.snapshot,
              workspaceId,
              workspacePath,
              pinned: true,
              expanded: false,
              presentation: 'pinned',
              onTogglePin: () => onUnpin(activeTab.id),
              onToggleExpand: () => onExpand(activeTab.id),
              onSnapshotUpdated: handleSnapshotUpdated,
            })
          : null}
      </div>
    </aside>
  );
};

export interface ExpandedSurfaceOverlayProps {
  threadId: string;
  workspaceId?: string | null;
  workspacePath?: string | null;
  expandedId: string | null;
  liveViews: readonly ShowViewSpec[];
  fallbackSnapshots?: ReadonlyMap<string, SurfaceSnapshot>;
  isPinned: (surfaceId: string) => boolean;
  onTogglePin: (surfaceId: string) => void;
  onCollapse: () => void;
  onViewUpdated?: (view: ShowViewSpec) => void;
}

/** Conversation-scoped overlay rendered inside `.chat-thread-frame` when a surface is expanded. */
export const ExpandedSurfaceOverlay: React.FC<ExpandedSurfaceOverlayProps> = ({
  workspaceId = null,
  workspacePath = null,
  expandedId,
  liveViews,
  fallbackSnapshots,
  isPinned,
  onTogglePin,
  onCollapse,
  onViewUpdated,
}) => {
  useEffect(() => {
    if (!expandedId) return undefined;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onCollapse();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expandedId, onCollapse]);

  const resolved = useMemo(
    () =>
      expandedId
        ? resolveSurfaceSnapshot(expandedId, liveViews, fallbackSnapshots)
        : { snapshot: null, liveView: null },
    [expandedId, fallbackSnapshots, liveViews]
  );

  const handleSnapshotUpdated = useCallback(
    (next: SurfaceSnapshot) => {
      if (!onViewUpdated) return;
      onViewUpdated(snapshotToShowViewSpec(next, resolved.liveView));
    },
    [onViewUpdated, resolved.liveView]
  );

  if (!expandedId || !resolved.snapshot) return null;

  return (
    <div
      className="ks-expanded-overlay"
      data-testid="expanded-surface-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={resolved.snapshot.title}
    >
      {renderSurfaceByKind({
        snapshot: resolved.snapshot,
        workspaceId,
        workspacePath,
        pinned: isPinned(resolved.snapshot.id),
        expanded: true,
        presentation: 'expanded',
        onTogglePin: () => onTogglePin(resolved.snapshot!.id),
        onToggleExpand: onCollapse,
        onSnapshotUpdated: handleSnapshotUpdated,
      })}
    </div>
  );
};
