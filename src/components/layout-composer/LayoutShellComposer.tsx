import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, PanelRight } from 'lucide-react';
import {
  resetLayoutResizeOverrides,
  setLayoutResizeOverride,
} from '../../lib/templates/layoutPreferences';
import { useEffectiveLayoutStructure, useLayoutOptions } from '../../lib/templates/useSurfaceSlot';
import type { LayoutWorkspaceCompanion } from '../../lib/templates/surfaceSlotTypes';
import type { DockScopeKey } from '../dock/dockScopeStore';
import type { ModRuntimeDataContext, ModWidgetAction } from '../../lib/mods/modTypes';
import type { SurfaceRenderContext } from '../../lib/surfaces/surfaceRegistry';
import { SurfaceTreeRenderer } from './SurfaceTreeRenderer';
import { AgentBoardBand } from './AgentBoardBand';
import { IdeStatusBand } from './IdeStatusBand';
import { MissionArrayBand } from './MissionArrayBand';
import { MissionHeaderBand } from './MissionHeaderBand';
import { PlansStripBand } from './PlansStripBand';
import { ReviewDiffCompanion } from './ReviewDiffCompanion';
import { SpecPreviewCompanion } from './SpecPreviewCompanion';
import { ThreadsHeaderBand } from './ThreadsHeaderBand';
import { WorkbenchEditorCompanion } from './WorkbenchEditorCompanion';
import { ZenBarBand } from './ZenBarBand';
import { ZenDotRail } from './ZenDotRail';
import { ZenDotsBand } from './ZenDotsBand';
import type { LayoutBandBaseProps } from './layoutComposerTypes';
import './layout-composer.css';
import './layout-bands.css';
import './layout-bands-focus-plans.css';
import './layout-companions.css';

export interface LayoutShellComposerProps extends LayoutBandBaseProps {
  activeLayoutId: string;
  /** Suppresses layout bands when full-stage overlays (Marketplace, Routines, Campaigns, Remote) are active. */
  suppressed?: boolean;
  rightDockOpen?: boolean;
  onToggleRightDock?: () => void;
  scopeKey?: DockScopeKey;
  isOccluded?: boolean;
  modRuntimeData?: ModRuntimeDataContext;
  onModAction?: (action: ModWidgetAction) => void;
  onOpenFile?: (filePath: string) => void;
  onStartAgent?: () => void;
  onOpenBrowserUrl?: (url: string) => void;
  /** Shared 36px top shell header rendered at y = 0 above composed layout bands. */
  chromeHeader?: React.ReactNode;
  children: React.ReactNode;
}

const FALLBACK_MOD_RUNTIME_DATA: ModRuntimeDataContext = {
  workspaceName: 'Workspace',
  workspaceChangedCount: 0,
  agentsTotalCount: 0,
  agentsRunningCount: 0,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 0,
  threadsActiveTitle: '',
  quotasSummaryPct: null,
  quotasStatusTone: 'neutral',
  quotasActiveLabel: '',
  tasksPendingCount: 0,
  tasksInProgressCount: 0,
  tasksCompletedCount: 0,
  sessionElapsedLabel: '00:00:00',
  skillsTotalCount: 0,
};

const NOOP_MOD_ACTION = () => {};

type DragAxis =
  | 'top-band'
  | 'bottom-band'
  | 'companion-vertical'
  | 'companion-horizontal'
  | 'plans-nav';

const NARROW_PLANS_BREAKPOINT_PX = 1040;
const DEFAULT_PLANS_NAV_PX = 248;

const LayoutShellComposerInner: React.FC<LayoutShellComposerProps> = ({
  activeLayoutId,
  suppressed = false,
  rightDockOpen = false,
  onToggleRightDock,
  scopeKey,
  isOccluded = false,
  modRuntimeData,
  onModAction,
  onOpenFile,
  onStartAgent,
  onOpenBrowserUrl,
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  workMode,
  onSelectThread,
  onSelectWorkspace,
  onNewChat,
  chromeHeader,
  children,
}) => {
  const layout = useEffectiveLayoutStructure();
  const workbenchOptions = useLayoutOptions('workbench');
  const plansOptions = useLayoutOptions('plans');
  const comp = layout.shellComposition;

  const topBand = comp?.topBand && comp.topBand !== 'none' ? comp.topBand : null;
  const bottomBand = comp?.bottomBand && comp.bottomBand !== 'none' ? comp.bottomBand : null;

  const rawCompanion: LayoutWorkspaceCompanion | null =
    comp?.workspaceCompanion && comp.workspaceCompanion !== 'none'
      ? comp.workspaceCompanion
      : null;

  // Honor workbench's `editor-position` option (`side` | `stacked`) live.
  const workspaceCompanion: LayoutWorkspaceCompanion | null = useMemo(() => {
    if (
      activeLayoutId === 'workbench' &&
      (rawCompanion === 'code-editor-left' || rawCompanion === 'code-editor-top')
    ) {
      if (workbenchOptions['editor-position'] === 'stacked') return 'code-editor-top';
      if (workbenchOptions['editor-position'] === 'side') return 'code-editor-left';
    }
    return rawCompanion;
  }, [activeLayoutId, rawCompanion, workbenchOptions]);

  const frameWorkspace = Boolean(comp?.frameWorkspace);
  const activeSurfaceTree =
    !suppressed && activeLayoutId !== 'default' ? layout.surfaceTree : undefined;

  const isComposed =
    !suppressed &&
    activeLayoutId !== 'default' &&
    Boolean(activeSurfaceTree || topBand || bottomBand || workspaceCompanion || frameWorkspace);

  const defaultSpecHidden =
    activeLayoutId === 'plans' && plansOptions['spec-pane'] === 'collapsed';

  const [editorCollapsed, setEditorCollapsed] = useState(false);
  const [specHidden, setSpecHidden] = useState<boolean>(defaultSpecHidden);
  const [specUserToggled, setSpecUserToggled] = useState(false);
  const [isNarrowMiddle, setIsNarrowMiddle] = useState(false);
  const [dragging, setDragging] = useState<DragAxis | null>(null);
  const [liveTopPx, setLiveTopPx] = useState<number | null>(null);
  const [liveBottomPx, setLiveBottomPx] = useState<number | null>(null);
  const [liveCompanionPct, setLiveCompanionPct] = useState<number | null>(null);
  const [plansNavPx, setPlansNavPx] = useState<number>(DEFAULT_PLANS_NAV_PX);

  const middleRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setEditorCollapsed(false);
    setSpecHidden(defaultSpecHidden);
    setSpecUserToggled(false);
    setLiveTopPx(null);
    setLiveBottomPx(null);
    setLiveCompanionPct(null);
    setPlansNavPx(DEFAULT_PLANS_NAV_PX);
  }, [activeLayoutId, defaultSpecHidden]);

  useEffect(() => {
    const el = middleRef.current;
    if (!el || workspaceCompanion !== 'plans-split' || typeof ResizeObserver === 'undefined') {
      setIsNarrowMiddle(false);
      return;
    }
    const updateWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) {
        setIsNarrowMiddle(w <= NARROW_PLANS_BREAKPOINT_PX);
      }
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [workspaceCompanion, isComposed]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const seededTopPx = comp?.topBandHeightPx ?? 240;
  const effectiveTopPx = liveTopPx ?? layout.resizeOverrides.topBandHeightPx ?? seededTopPx;
  const isTopResizable = topBand === 'agent-board' || topBand === 'plans-strip';

  const seededBottomPx = comp?.bottomBandHeightPx ?? 168;
  const effectiveBottomPx =
    liveBottomPx ?? layout.resizeOverrides.bottomBandHeightPx ?? seededBottomPx;
  const isBottomResizable = bottomBand === 'mission-array';

  const seededCompanionPct = comp?.companionRatioPct ?? 48;
  const effectiveCompanionPct =
    liveCompanionPct ?? layout.resizeOverrides.companionRatioPct ?? seededCompanionPct;

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, selectedWorkspaceId]
  );
  const activeThread = useMemo(
    () => threads.find((t) => t.id === selectedThreadId) ?? null,
    [threads, selectedThreadId]
  );

  const startDrag = useCallback(
    (axis: DragAxis, startEvent: React.PointerEvent) => {
      startEvent.preventDefault();
      dragCleanupRef.current?.();
      setDragging(axis);

      const startY = startEvent.clientY;
      const startX = startEvent.clientX;
      const startTop = effectiveTopPx;
      const startBottom = effectiveBottomPx;
      const startPct = effectiveCompanionPct;
      const startPlansNav = plansNavPx;
      const middleRect = middleRef.current?.getBoundingClientRect();

      let latestVal: number | null = null;

      const onMove = (ev: PointerEvent) => {
        if (axis === 'top-band') {
          const next = Math.min(440, Math.max(150, Math.round(startTop + (ev.clientY - startY))));
          latestVal = next;
          setLiveTopPx(next);
        } else if (axis === 'bottom-band') {
          const next = Math.min(
            340,
            Math.max(116, Math.round(startBottom - (ev.clientY - startY)))
          );
          latestVal = next;
          setLiveBottomPx(next);
        } else if (axis === 'plans-nav') {
          const next = Math.min(
            360,
            Math.max(200, Math.round(startPlansNav + (ev.clientX - startX)))
          );
          latestVal = next;
          setPlansNavPx(next);
        } else if (axis === 'companion-vertical' && middleRect && middleRect.height > 0) {
          const deltaPct = ((ev.clientY - startY) / middleRect.height) * 100;
          const next = Math.min(66, Math.max(26, Math.round(startPct + deltaPct)));
          latestVal = next;
          setLiveCompanionPct(next);
        } else if (axis === 'companion-horizontal' && middleRect && middleRect.width > 0) {
          const isRightSide =
            workspaceCompanion === 'spec-preview-right' ||
            workspaceCompanion === 'mission-array-right' ||
            workspaceCompanion === 'plans-split';
          const direction = isRightSide ? -1 : 1;
          const deltaPct = (((ev.clientX - startX) * direction) / middleRect.width) * 100;
          const next = Math.min(66, Math.max(22, Math.round(startPct + deltaPct)));
          latestVal = next;
          setLiveCompanionPct(next);
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        dragCleanupRef.current = null;
      };

      const onUp = () => {
        cleanup();
        setDragging(null);
        if (latestVal !== null) {
          if (axis === 'top-band') {
            setLayoutResizeOverride(activeLayoutId, { topBandHeightPx: latestVal });
          } else if (axis === 'bottom-band') {
            setLayoutResizeOverride(activeLayoutId, { bottomBandHeightPx: latestVal });
          } else if (axis !== 'plans-nav') {
            setLayoutResizeOverride(activeLayoutId, { companionRatioPct: latestVal });
          }
        }
        setLiveTopPx(null);
        setLiveBottomPx(null);
        setLiveCompanionPct(null);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      dragCleanupRef.current = cleanup;
    },
    [
      activeLayoutId,
      effectiveBottomPx,
      effectiveCompanionPct,
      effectiveTopPx,
      plansNavPx,
      workspaceCompanion,
    ]
  );

  const bandProps: LayoutBandBaseProps = {
    workspaces,
    threads,
    agents,
    selectedWorkspaceId,
    selectedThreadId,
    workMode,
    onSelectThread,
    onSelectWorkspace,
    onNewChat,
  };

  const renderTopBand = () => {
    switch (topBand) {
      case 'agent-board':
        return <AgentBoardBand {...bandProps} orientation="top" />;
      case 'mission-header':
        return <MissionHeaderBand {...bandProps} />;
      case 'zen-bar':
        return <ZenBarBand {...bandProps} />;
      case 'threads-header':
        return (
          <ThreadsHeaderBand
            {...bandProps}
            onToggleRightDock={onToggleRightDock}
            rightDockOpen={rightDockOpen}
          />
        );
      case 'plans-strip':
        return <PlansStripBand {...bandProps} orientation="top" />;
      default:
        return null;
    }
  };

  const renderBottomBand = () => {
    switch (bottomBand) {
      case 'mission-array':
        return <MissionArrayBand {...bandProps} orientation="bottom" />;
      case 'zen-dots':
        return <ZenDotsBand {...bandProps} />;
      case 'ide-status-strip':
        return <IdeStatusBand {...bandProps} />;
      default:
        return null;
    }
  };

  const showLiveRail =
    isComposed &&
    frameWorkspace &&
    topBand !== 'threads-header' &&
    topBand !== 'zen-bar';

  const liveRailPrefix =
    topBand === 'mission-header'
      ? '01 / LIVE COMMAND FEED'
      : workMode === 'code'
        ? 'LIVE TERMINAL'
        : 'LIVE WORKSPACE';

  const hasSpecPane =
    workspaceCompanion === 'spec-preview-right' || workspaceCompanion === 'plans-split';
  const effectiveSpecHidden =
    specHidden || (workspaceCompanion === 'plans-split' && isNarrowMiddle && !specUserToggled);

  const activeCompanion =
    workspaceCompanion === 'spec-preview-right' && effectiveSpecHidden
      ? null
      : workspaceCompanion;

  const isLeftSplitCompanion =
    activeCompanion === 'review-diff-left' ||
    activeCompanion === 'agent-board-left' ||
    activeCompanion === 'code-editor-left';
  const isRightSplitCompanion =
    activeCompanion === 'spec-preview-right' || activeCompanion === 'mission-array-right';
  const isZenRail = activeCompanion === 'zen-rail-left';
  const isPlansSplit = activeCompanion === 'plans-split';
  const isVerticalCompanion = activeCompanion === 'code-editor-top';

  const middleClassName = !isComposed
    ? 'lsc-middle lsc-middle--passthrough'
    : isLeftSplitCompanion
      ? 'lsc-middle lsc-middle--split-left'
      : isRightSplitCompanion
        ? 'lsc-middle lsc-middle--split-right'
        : isZenRail
          ? 'lsc-middle lsc-middle--zen-rail'
          : isPlansSplit
            ? 'lsc-middle lsc-middle--plans-split'
            : isVerticalCompanion
              ? editorCollapsed
                ? 'lsc-middle lsc-middle--split-top-collapsed'
                : 'lsc-middle lsc-middle--split-top'
              : 'lsc-middle';

  const middleStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!isComposed || !activeCompanion) return undefined;
    return {
      '--lsc-companion-pct': `${effectiveCompanionPct}%`,
      '--lsc-plans-nav-px': `${plansNavPx}px`,
    } as React.CSSProperties;
  }, [isComposed, activeCompanion, effectiveCompanionPct, plansNavPx]);

  const handleToggleSpec = (hidden: boolean) => {
    setSpecUserToggled(true);
    setSpecHidden(hidden);
  };

  // Positional slot 0: left or top companion (always rendered in index 0 so slot 1 never remounts!)
  const renderBeforeWorkspace = () => {
    if (!isComposed || !activeCompanion) return null;

    if (activeCompanion === 'code-editor-top') {
      return (
        <>
          <div className="lsc-companion lsc-companion--top">
            <WorkbenchEditorCompanion
              collapsed={editorCollapsed}
              onToggleCollapse={() => setEditorCollapsed((prev) => !prev)}
              orientation="top"
              workspaceId={selectedWorkspaceId}
              workspaceName={activeWorkspace?.displayName}
            />
          </div>
          {!editorCollapsed && (
            <div
              aria-label="Resize code viewer"
              aria-orientation="horizontal"
              className="lsc-grip lsc-grip--ns"
              data-dragging={dragging === 'companion-vertical' ? 'true' : undefined}
              onDoubleClick={() =>
                resetLayoutResizeOverrides(activeLayoutId, 'companionRatioPct')
              }
              onPointerDown={(e) => startDrag('companion-vertical', e)}
              role="separator"
              tabIndex={0}
            />
          )}
        </>
      );
    }

    if (activeCompanion === 'zen-rail-left') {
      return (
        <div className="lsc-companion lsc-companion--zen-rail">
          <ZenDotRail {...bandProps} />
        </div>
      );
    }

    if (activeCompanion === 'plans-split') {
      return (
        <>
          <div className="lsc-companion lsc-companion--plans-nav">
            <PlansStripBand {...bandProps} orientation="side" />
          </div>
          <div
            aria-label="Resize plans navigator"
            aria-orientation="vertical"
            className="lsc-grip lsc-grip--ew"
            data-dragging={dragging === 'plans-nav' ? 'true' : undefined}
            onDoubleClick={() => setPlansNavPx(DEFAULT_PLANS_NAV_PX)}
            onPointerDown={(e) => startDrag('plans-nav', e)}
            role="separator"
            tabIndex={0}
          />
        </>
      );
    }

    if (activeCompanion === 'agent-board-left') {
      return (
        <>
          <div className="lsc-companion lsc-companion--left">
            <AgentBoardBand {...bandProps} orientation="side" />
          </div>
          <div
            aria-label="Resize agent board"
            aria-orientation="vertical"
            className="lsc-grip lsc-grip--ew"
            data-dragging={dragging === 'companion-horizontal' ? 'true' : undefined}
            onDoubleClick={() =>
              resetLayoutResizeOverrides(activeLayoutId, 'companionRatioPct')
            }
            onPointerDown={(e) => startDrag('companion-horizontal', e)}
            role="separator"
            tabIndex={0}
          />
        </>
      );
    }

    if (activeCompanion === 'code-editor-left') {
      return (
        <>
          <div className="lsc-companion lsc-companion--left">
            <WorkbenchEditorCompanion
              collapsed={false}
              onToggleCollapse={() => {}}
              orientation="side"
              workspaceId={selectedWorkspaceId}
              workspaceName={activeWorkspace?.displayName}
            />
          </div>
          <div
            aria-label="Resize code viewer"
            aria-orientation="vertical"
            className="lsc-grip lsc-grip--ew"
            data-dragging={dragging === 'companion-horizontal' ? 'true' : undefined}
            onDoubleClick={() =>
              resetLayoutResizeOverrides(activeLayoutId, 'companionRatioPct')
            }
            onPointerDown={(e) => startDrag('companion-horizontal', e)}
            role="separator"
            tabIndex={0}
          />
        </>
      );
    }

    if (activeCompanion === 'review-diff-left') {
      return (
        <>
          <div className="lsc-companion lsc-companion--left">
            <ReviewDiffCompanion
              workspaceId={selectedWorkspaceId}
              workspaceName={activeWorkspace?.displayName}
            />
          </div>
          <div
            aria-label="Resize diff review split"
            aria-orientation="vertical"
            className="lsc-grip lsc-grip--ew"
            data-dragging={dragging === 'companion-horizontal' ? 'true' : undefined}
            onDoubleClick={() =>
              resetLayoutResizeOverrides(activeLayoutId, 'companionRatioPct')
            }
            onPointerDown={(e) => startDrag('companion-horizontal', e)}
            role="separator"
            tabIndex={0}
          />
        </>
      );
    }

    return null;
  };

  // Positional slot 2: right companion
  const renderAfterWorkspace = () => {
    if (!isComposed || !activeCompanion) return null;

    if (activeCompanion === 'mission-array-right') {
      return (
        <>
          <div
            aria-label="Resize operations array"
            aria-orientation="vertical"
            className="lsc-grip lsc-grip--ew"
            data-dragging={dragging === 'companion-horizontal' ? 'true' : undefined}
            onDoubleClick={() =>
              resetLayoutResizeOverrides(activeLayoutId, 'companionRatioPct')
            }
            onPointerDown={(e) => startDrag('companion-horizontal', e)}
            role="separator"
            tabIndex={0}
          />
          <div className="lsc-companion lsc-companion--right">
            <MissionArrayBand {...bandProps} orientation="side" />
          </div>
        </>
      );
    }

    if (
      (activeCompanion === 'spec-preview-right' || activeCompanion === 'plans-split') &&
      !effectiveSpecHidden
    ) {
      return (
        <>
          <div
            aria-label="Resize spec preview"
            aria-orientation="vertical"
            className="lsc-grip lsc-grip--ew"
            data-dragging={dragging === 'companion-horizontal' ? 'true' : undefined}
            onDoubleClick={() =>
              resetLayoutResizeOverrides(activeLayoutId, 'companionRatioPct')
            }
            onPointerDown={(e) => startDrag('companion-horizontal', e)}
            role="separator"
            tabIndex={0}
          />
          <div className="lsc-companion lsc-companion--right">
            <SpecPreviewCompanion
              onCollapse={() => handleToggleSpec(true)}
              workspaceId={selectedWorkspaceId}
            />
          </div>
        </>
      );
    }

    return null;
  };

  const isHorizontalDrag = dragging === 'companion-horizontal' || dragging === 'plans-nav';

  const surfaceRenderContext = useMemo<SurfaceRenderContext>(
    () => ({
      workspaceNode: children,
      workspaces,
      threads,
      agents,
      selectedWorkspaceId,
      selectedThreadId,
      workMode,
      scopeKey,
      isOccluded,
      rightDockOpen,
      onToggleRightDock,
      onSelectThread,
      onSelectWorkspace,
      onNewChat,
      onStartAgent,
      onOpenFile,
      onOpenBrowserUrl,
      modRuntimeData: modRuntimeData ?? FALLBACK_MOD_RUNTIME_DATA,
      onModAction: onModAction ?? NOOP_MOD_ACTION,
      isResizing: Boolean(dragging),
    }),
    [
      agents,
      children,
      dragging,
      isOccluded,
      modRuntimeData,
      onModAction,
      onNewChat,
      onOpenBrowserUrl,
      onOpenFile,
      onSelectThread,
      onSelectWorkspace,
      onStartAgent,
      onToggleRightDock,
      rightDockOpen,
      scopeKey,
      selectedThreadId,
      selectedWorkspaceId,
      threads,
      workMode,
      workspaces,
    ]
  );

  if (activeSurfaceTree) {
    return (
      <div
        className="lsc-root lsc-root--active"
        data-composed="true"
        data-layout-composer-id={activeLayoutId}
        data-testid="layout-shell-composer"
      >
        {chromeHeader}
        <SurfaceTreeRenderer
          activeLayoutId={activeLayoutId}
          tree={activeSurfaceTree}
          surfaceNodeSizes={layout.resizeOverrides.surfaceNodeSizes}
          renderContext={surfaceRenderContext}
        />
      </div>
    );
  }

  return (
    <div
      className={isComposed ? 'lsc-root lsc-root--active' : 'lsc-root lsc-root--passthrough'}
      data-composed={isComposed ? 'true' : undefined}
      data-layout-composer-id={isComposed ? activeLayoutId : undefined}
      data-testid={isComposed ? 'layout-shell-composer' : undefined}
    >
      {isComposed && chromeHeader}
      {isComposed && topBand && (
        <>
          <div
            className={`lsc-slot-top lsc-slot-top--${topBand}`}
            style={isTopResizable ? { height: `${effectiveTopPx}px` } : undefined}
          >
            {renderTopBand()}
          </div>
          {isTopResizable && (
            <div
              aria-label="Resize top band"
              aria-orientation="horizontal"
              className="lsc-grip lsc-grip--ns"
              data-dragging={dragging === 'top-band' ? 'true' : undefined}
              onDoubleClick={() => resetLayoutResizeOverrides(activeLayoutId, 'topBandHeightPx')}
              onPointerDown={(e) => startDrag('top-band', e)}
              role="separator"
              tabIndex={0}
            />
          )}
        </>
      )}

      <div ref={middleRef} className={middleClassName} style={middleStyle}>
        {renderBeforeWorkspace()}

        {/* Always-mounted live workspace slot: children (<AppMainStage />) never remounts */}
        <div
          key="live-workspace-slot"
          className={
            isComposed
              ? `lsc-workspace-slot${frameWorkspace ? ' lsc-workspace-slot--framed' : ''}`
              : 'lsc-workspace-slot lsc-workspace-slot--passthrough'
          }
          data-testid={isComposed ? 'layout-live-workspace-slot' : undefined}
        >
          {showLiveRail && (
            <div className="lsc-workspace-rail" data-testid="layout-live-workspace-rail">
              <div className="lsc-workspace-rail__left">
                <span className="lsc-workspace-rail__badge">{liveRailPrefix}</span>
                <span className="lsc-workspace-rail__path">
                  {activeWorkspace?.displayName || 'Workspace'}
                  {activeThread?.title ? ` / ${activeThread.title}` : ''}
                </span>
              </div>
              <div className="lsc-workspace-rail__right">
                {hasSpecPane && effectiveSpecHidden && (
                  <button
                    className="lsc-action-btn"
                    onClick={() => handleToggleSpec(false)}
                    type="button"
                  >
                    Show Spec
                  </button>
                )}
                {onToggleRightDock && (
                  <button
                    aria-pressed={rightDockOpen}
                    className="lsc-icon-btn"
                    onClick={onToggleRightDock}
                    title={rightDockOpen ? 'Hide side tools' : 'Open side tools'}
                    type="button"
                  >
                    <PanelRight size={13} />
                  </button>
                )}
              </div>
            </div>
          )}

          {isComposed && !showLiveRail && hasSpecPane && effectiveSpecHidden && (
            <button
              className="lsc-floating-spec-btn"
              data-testid="layout-show-spec-btn"
              onClick={() => handleToggleSpec(false)}
              title="Open specification preview"
              type="button"
            >
              <FileText size={12} aria-hidden="true" />
              <span>Spec</span>
            </button>
          )}

          <div
            className={
              isComposed ? 'lsc-workspace-slot__body' : 'lsc-workspace-slot__passthrough'
            }
          >
            {children}
          </div>
        </div>

        {renderAfterWorkspace()}
      </div>

      {isComposed && bottomBand && (
        <>
          {isBottomResizable && (
            <div
              aria-label="Resize bottom band"
              aria-orientation="horizontal"
              className="lsc-grip lsc-grip--ns"
              data-dragging={dragging === 'bottom-band' ? 'true' : undefined}
              onDoubleClick={() =>
                resetLayoutResizeOverrides(activeLayoutId, 'bottomBandHeightPx')
              }
              onPointerDown={(e) => startDrag('bottom-band', e)}
              role="separator"
              tabIndex={0}
            />
          )}
          <div
            className={`lsc-slot-bottom lsc-slot-bottom--${bottomBand}`}
            style={isBottomResizable ? { height: `${effectiveBottomPx}px` } : undefined}
          >
            {renderBottomBand()}
          </div>
        </>
      )}

      {dragging && (
        <div
          aria-hidden="true"
          className={`lsc-drag-overlay lsc-drag-overlay--${isHorizontalDrag ? 'ew' : 'ns'}`}
        />
      )}
    </div>
  );
};
export const LayoutShellComposer = React.memo(LayoutShellComposerInner);
LayoutShellComposer.displayName = 'LayoutShellComposer';
