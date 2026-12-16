import React from 'react';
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
  effectiveScopeKeyRef,
  buildPanelRenderContext,
  locale,
  t,
}) => (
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
                return (
                  <button
                    key={cand.id}
                    type="button"
                    role="tab"
                    aria-selected={isSecSelected}
                    className={`side-dock-split__pill${isSecSelected ? ' side-dock-split__pill--selected' : ''}`}
                    onClick={() =>
                      setSideDockSecondaryTab(effectiveScopeKeyRef.current, cand.id, {
                        enableSplit: true,
                      })
                    }
                    title={candDef.tooltip}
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
