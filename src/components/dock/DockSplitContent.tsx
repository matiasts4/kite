import React, { useRef, useState } from 'react';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { CloseGlyph } from '../dockIcons';
import { type DockTabItem, resolveLocalizedTabDef } from './dockConfig';
import {
  MAX_SIDE_DOCK_SPLIT_RATIO_PCT,
  MIN_SIDE_DOCK_SPLIT_RATIO_PCT,
  type DockScopeKey,
  setSideDockSecondaryTab,
  setSideDockSplit,
} from './dockScopeStore';
import { usePointerDrag } from './dockTabPhysics';
import {
  beginSnapDrag,
  cancelSnapDrag,
  endSnapDrag,
  mapDockKindToSnapKind,
  updateSnapDragPointer,
} from '../../lib/workbench/tabSnapDragStore';
import {
  emitCrossSurfaceTransfer,
  isTransferableDockKind,
} from '../app/workbenchTabTransfer';
import {
  type RightDockPanelRenderContext,
  renderRegisteredPanelBody,
} from './panelRegistry';

export interface DockSplitContentProps {
  pageContainerRef: React.RefObject<HTMLDivElement>;
  splitPrimaryRef: React.RefObject<HTMLDivElement>;
  isSplitActive: boolean;
  activeTab: DockTabItem | undefined;
  secondaryTab: DockTabItem | null;
  secondaryCandidates: DockTabItem[];
  keepAliveTerminalTabs: DockTabItem[];
  effectiveSplitRatioPct: number;
  draggingSplit: boolean;
  onSplitDividerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onSplitDividerDoubleClick: () => void;
  onSplitDividerKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  onPromoteSecondaryTab?: (tabId: string) => void;
  effectiveScopeKeyRef: React.MutableRefObject<DockScopeKey>;
  buildPanelRenderContext: (
    tab: DockTabItem,
    overrides?: { isFocusedOverride?: boolean }
  ) => RightDockPanelRenderContext;
  locale: 'en' | 'es';
  t: (key: any, vars?: Record<string, string | number>) => string;
}

export const DockSplitContent: React.FC<DockSplitContentProps> = ({
  pageContainerRef,
  splitPrimaryRef,
  isSplitActive,
  activeTab,
  secondaryTab,
  secondaryCandidates,
  keepAliveTerminalTabs,
  effectiveSplitRatioPct,
  draggingSplit,
  onSplitDividerDown,
  onSplitDividerDoubleClick,
  onSplitDividerKeyDown,
  onPromoteSecondaryTab,
  effectiveScopeKeyRef,
  buildPanelRenderContext,
  locale,
  t,
}) => {
  const dragTabRef = useRef<DockTabItem | null>(null);
  const didDragRef = useRef(false);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);

  const secondaryDrag = usePointerDrag({
    enabled: isSplitActive,
    threshold: 6,
    onStart: (pos) => {
      const tab = dragTabRef.current;
      if (!tab || !isTransferableDockKind(tab.kind)) return;
      const def = resolveLocalizedTabDef(tab, locale);
      didDragRef.current = true;
      setDraggingTabId(tab.id);
      beginSnapDrag(
        {
          kind: mapDockKindToSnapKind(tab.kind),
          sourceSurface: 'right-dock',
          title: def.label,
          tabId: tab.id,
          terminalSessionId: tab.terminalSessionId ?? undefined,
          terminalEngine: tab.terminalEngine ?? undefined,
          fromSplitSecondary: true,
        },
        pos.clientX,
        pos.clientY,
      );
    },
    onMove: (pos) => {
      if (!dragTabRef.current) return;
      updateSnapDragPointer(pos.clientX, pos.clientY);
    },
    onEnd: (pos) => {
      const tab = dragTabRef.current;
      dragTabRef.current = null;
      setDraggingTabId(null);
      window.setTimeout(() => {
        didDragRef.current = false;
      }, 0);
      if (!tab) return;
      updateSnapDragPointer(pos.clientX, pos.clientY);
      const { payload, target } = endSnapDrag();
      if (!payload || !target || !target.allowed) return;
      if (target.surface === 'center') {
        emitCrossSurfaceTransfer({
          direction: 'to-center',
          payload,
          target,
          sourceScopeKey: effectiveScopeKeyRef.current,
        });
      } else if (target.surface === 'right-dock' && target.zone === 'dock-tab') {
        if (onPromoteSecondaryTab) {
          onPromoteSecondaryTab(tab.id);
        } else {
          setSideDockSplit(effectiveScopeKeyRef.current, { enabled: false });
        }
      }
    },
    onCancel: () => {
      dragTabRef.current = null;
      setDraggingTabId(null);
      cancelSnapDrag();
      window.setTimeout(() => {
        didDragRef.current = false;
      }, 0);
    },
  });

  return (
  <div
    ref={pageContainerRef}
    className={`app-browser-sidebar__page${isSplitActive ? ' app-browser-sidebar__page--split' : ''}`}
    data-side-dock-split={isSplitActive ? 'true' : undefined}
  >
    {isSplitActive && activeTab && secondaryTab ? (
      <>
        <div
          ref={splitPrimaryRef}
          className="side-dock-split__primary"
          data-testid="side-dock-split-primary"
          style={{ flexBasis: `${effectiveSplitRatioPct}%` }}
        >
          <ErrorBoundary name={`RightDockView:${activeTab.kind}`}>
            {renderRegisteredPanelBody(activeTab, buildPanelRenderContext(activeTab))}
          </ErrorBoundary>
        </div>

        <div
          role="separator"
          className="side-dock-split__divider"
          data-testid="side-dock-split-divider"
          aria-label={t('resizeSplitDockPanes')}
          aria-orientation="horizontal"
          aria-valuemin={MIN_SIDE_DOCK_SPLIT_RATIO_PCT}
          aria-valuemax={MAX_SIDE_DOCK_SPLIT_RATIO_PCT}
          aria-valuenow={effectiveSplitRatioPct}
          data-dragging={draggingSplit ? 'true' : undefined}
          onPointerDown={onSplitDividerDown}
          onDoubleClick={onSplitDividerDoubleClick}
          onKeyDown={onSplitDividerKeyDown}
          tabIndex={0}
        />

        <div
          className="side-dock-split__secondary"
          data-testid="side-dock-split-secondary"
        >
          <div className="side-dock-split__secondary-header">
            <div
              role="tablist"
              aria-label={t('secondarySplitPaneTabs')}
              className="side-dock-split__picker"
            >
              {secondaryCandidates.map((cand) => {
                const candDef = resolveLocalizedTabDef(cand, locale);
                const isSecSelected = cand.id === secondaryTab.id;
                const isDraggable = isTransferableDockKind(cand.kind);
                return (
                  <button
                    key={cand.id}
                    type="button"
                    role="tab"
                    aria-selected={isSecSelected}
                    data-tab-id={cand.id}
                    data-kind={cand.kind}
                    data-dragging={draggingTabId === cand.id ? 'true' : undefined}
                    data-tauri-drag-region="false"
                    className={`side-dock-split__pill${isSecSelected ? ' side-dock-split__pill--selected' : ''}${isDraggable ? ' side-dock-split__pill--draggable' : ''}`}
                    onPointerDown={(event) => {
                      if (!isDraggable || event.button !== 0 || !event.isPrimary) return;
                      dragTabRef.current = cand;
                      secondaryDrag.onPointerDown(event);
                    }}
                    onClick={() => {
                      if (didDragRef.current) return;
                      setSideDockSecondaryTab(effectiveScopeKeyRef.current, cand.id, {
                        enableSplit: true,
                      });
                    }}
                    title={isDraggable ? t('dragToReorder', { tooltip: candDef.tooltip }) : candDef.tooltip}
                  >
                    {candDef.renderIcon()}
                    <span>{candDef.label}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="side-dock-split__close"
              aria-label={t('closeSplitPane')}
              title={t('closeSplitPane')}
              onClick={() =>
                setSideDockSplit(effectiveScopeKeyRef.current, { enabled: false })
              }
            >
              <CloseGlyph />
            </button>
          </div>
          <div className="side-dock-split__secondary-body">
            <ErrorBoundary name={`RightDockSecondaryView:${secondaryTab.kind}`}>
              {renderRegisteredPanelBody(
                secondaryTab,
                buildPanelRenderContext(secondaryTab)
              )}
            </ErrorBoundary>
          </div>
        </div>
      </>
    ) : (
      <>
        {activeTab && activeTab.kind !== 'terminal' && (
          <ErrorBoundary name={`RightDockView:${activeTab.kind}`}>
            {renderRegisteredPanelBody(activeTab, buildPanelRenderContext(activeTab))}
          </ErrorBoundary>
        )}
        {keepAliveTerminalTabs.map((termTab) => {
          const sid = termTab.terminalSessionId!.trim();
          const isTabActive = activeTab?.id === termTab.id;
          return (
            <div
              key={sid}
              className="right-dock-terminal-keepalive"
              data-terminal-active={isTabActive ? 'true' : 'false'}
              aria-hidden={!isTabActive || undefined}
              style={
                isTabActive
                  ? {
                      display: 'flex',
                      flexDirection: 'column',
                      flex: '1 1 auto',
                      minWidth: 0,
                      minHeight: 0,
                      width: '100%',
                      height: '100%',
                    }
                  : { display: 'none' }
              }
            >
              <ErrorBoundary name="RightDockView:terminal">
                {renderRegisteredPanelBody(
                  termTab,
                  buildPanelRenderContext(termTab, { isFocusedOverride: isTabActive })
                )}
              </ErrorBoundary>
            </div>
          );
        })}
      </>
    )}
  </div>
  );
};
