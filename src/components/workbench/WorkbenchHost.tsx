import React, { useCallback, useMemo } from 'react';
import {
  listAllTabs,
  type WorkbenchStorageLike,
  type WorkbenchTab,
} from '../../lib/workbench';
import {
  FloatingTerminalDrawer,
  type FloatingTerminalTab,
} from '../terminal-ux/FloatingTerminalDrawer';
import {
  RetainedSurfaceHost,
  RetainedSurfaceProvider,
  RetainedSurfaceSlot,
} from './RetainedSurfaceHost';
import {
  WorkbenchStage,
  type WorkbenchRecentThreadOption,
  type WorkbenchStageProps,
} from './WorkbenchStage';
export type { WorkbenchRecentThreadOption };
import {
  useWorkbenchController,
  type UseWorkbenchControllerOptions,
  type UseWorkbenchControllerResult,
} from './useWorkbenchController';

export type WorkbenchSurfaceRenderer = (tab: WorkbenchTab, isActive: boolean) => React.ReactNode;

export interface WorkbenchHostProps
  extends Omit<WorkbenchStageProps, 'state' | 'dispatch' | 'renderTabContent'>,
    UseWorkbenchControllerOptions {
  /** Optional external controller when the host shell dispatches workbench actions directly. */
  controller?: UseWorkbenchControllerResult;
  renderThread?: WorkbenchSurfaceRenderer;
  renderTerminal?: WorkbenchSurfaceRenderer;
  renderEditor?: WorkbenchSurfaceRenderer;
  renderDiff?: WorkbenchSurfaceRenderer;
  renderBrowser?: WorkbenchSurfaceRenderer;
  renderMobile?: WorkbenchSurfaceRenderer;
  renderSubagent?: WorkbenchSurfaceRenderer;
  renderPanel?: WorkbenchSurfaceRenderer;
  /** Optional override mapping a tab to its persistent portal host key. */
  resolveRetainedKey?: (tab: WorkbenchTab) => string;
  /** Keys that must mount immediately in frame 1 (e.g. primary chat surface). */
  prioritySurfaceKeys?: ReadonlyArray<string>;
  /** Defer active non-priority companion panes until post-paint and keep background tabs unmounted. */
  deferSecondarySurfaces?: boolean;
  renderFloatingTerminal?: (tab: FloatingTerminalTab) => React.ReactNode;
  enableFloatingTerminal?: boolean;
  workspaceId?: string;
  storage?: WorkbenchStorageLike | null;
}

const HOST_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  width: '100%',
  height: '100%',
  minWidth: 0,
  minHeight: 0,
  position: 'relative',
  overflow: 'hidden',
};

function floatingTabToWorkbenchTab(tab: FloatingTerminalTab, workspaceId?: string): WorkbenchTab {
  const terminalId = tab.sessionId?.trim() || tab.id;
  return {
    id: `tab-terminal-${terminalId}`,
    kind: 'terminal',
    title: tab.title,
    resourceKey: `terminal:${terminalId}`,
    workspaceId,
    iconKey: 'terminal',
    metadata: {
      ...(tab.cwd ? { cwd: tab.cwd } : {}),
      ...(tab.sessionId ? { sessionId: tab.sessionId } : {}),
      floating: true,
    },
  };
}

interface WorkbenchHostViewProps
  extends Omit<WorkbenchHostProps, keyof UseWorkbenchControllerOptions | 'controller'> {
  controller: UseWorkbenchControllerResult;
  workspaceId?: string;
}

const WorkbenchHostView: React.FC<WorkbenchHostViewProps> = ({
  controller,
  workspaceId,
  renderThread,
  renderTerminal,
  renderEditor,
  renderDiff,
  renderBrowser,
  renderMobile,
  renderSubagent,
  renderPanel,
  resolveRetainedKey,
  prioritySurfaceKeys,
  deferSecondarySurfaces,
  renderFloatingTerminal,
  enableFloatingTerminal = true,
  className,
  ...stageProps
}) => {
  const {
    state,
    dispatch,
    activeResourceKeys,
    floatingOpen,
    setFloatingOpen,
    floatingMinimized,
    setFloatingMinimized,
    floatingTabs,
    activeFloatingTabId,
    selectFloatingTab,
    newFloatingTab,
    closeFloatingTab,
    dockFloatingTabToCenter,
  } = controller;

  const { tabsBySurfaceKey, mountedSurfaceKeys, activeSurfaceKeys } = useMemo(() => {
    const byKey = new Map<string, WorkbenchTab>();
    const mounted: string[] = [];
    const active = new Set<string>();
    const seen = new Set<string>();
    const resolveKey = (tab: WorkbenchTab) => (resolveRetainedKey ? resolveRetainedKey(tab) : tab.resourceKey);
    for (const tab of listAllTabs(state.layout)) {
      const key = resolveKey(tab);
      if (!key) continue;
      if (!byKey.has(key)) byKey.set(key, tab);
      if (!seen.has(key)) {
        seen.add(key);
        mounted.push(key);
      }
      if (tab.resourceKey && activeResourceKeys.has(tab.resourceKey)) active.add(key);
    }
    return { tabsBySurfaceKey: byKey, mountedSurfaceKeys: mounted, activeSurfaceKeys: active };
  }, [activeResourceKeys, resolveRetainedKey, state.layout]);

  const renderByKind = useCallback(
    (tab: WorkbenchTab, isActive: boolean): React.ReactNode => {
      switch (tab.kind) {
        case 'thread':
          return renderThread ? renderThread(tab, isActive) : (
            <div data-testid={`workbench-fallback-thread-${tab.id}`}>{tab.title}</div>
          );
        case 'terminal':
          return renderTerminal ? renderTerminal(tab, isActive) : (
            <div data-testid={`workbench-fallback-terminal-${tab.id}`}>{tab.title}</div>
          );
        case 'editor':
          return renderEditor ? renderEditor(tab, isActive) : (
            <div data-testid={`workbench-fallback-editor-${tab.id}`}>{tab.title}</div>
          );
        case 'diff':
          return renderDiff ? renderDiff(tab, isActive) : (
            <div data-testid={`workbench-fallback-diff-${tab.id}`}>{tab.title}</div>
          );
        case 'browser':
          return renderBrowser ? renderBrowser(tab, isActive) : (
            <div data-testid={`workbench-fallback-browser-${tab.id}`}>{tab.title}</div>
          );
        case 'mobile':
          return renderMobile ? renderMobile(tab, isActive) : (
            <div data-testid={`workbench-fallback-mobile-${tab.id}`}>{tab.title}</div>
          );
        case 'subagent':
          return renderSubagent ? renderSubagent(tab, isActive) : (
            <div data-testid={`workbench-fallback-subagent-${tab.id}`}>{tab.title}</div>
          );
        case 'panel':
          return renderPanel ? renderPanel(tab, isActive) : (
            <div data-testid={`workbench-fallback-panel-${tab.id}`}>{tab.title}</div>
          );
      }
    },
    [renderBrowser, renderDiff, renderEditor, renderMobile, renderPanel, renderSubagent, renderTerminal, renderThread],
  );

  const renderSurface = useCallback(
    (surfaceKey: string, isActive: boolean): React.ReactNode => {
      const tab = tabsBySurfaceKey.get(surfaceKey);
      return tab ? renderByKind(tab, isActive) : null;
    },
    [renderByKind, tabsBySurfaceKey],
  );

  const renderTabContent = useCallback(
    (tab: WorkbenchTab, _groupId: string, isActive: boolean): React.ReactNode => (
      <RetainedSurfaceSlot
        resourceKey={resolveRetainedKey ? resolveRetainedKey(tab) : tab.resourceKey}
        isActive={isActive}
      />
    ),
    [resolveRetainedKey],
  );

  const renderFloatingPane = useCallback(
    (tab: FloatingTerminalTab): React.ReactNode => {
      if (renderFloatingTerminal) return renderFloatingTerminal(tab);
      if (renderTerminal) return renderTerminal(floatingTabToWorkbenchTab(tab, workspaceId), true);
      return <div data-testid={`floating-terminal-fallback-${tab.id}`}>{tab.title}</div>;
    },
    [renderFloatingTerminal, renderTerminal, workspaceId],
  );

  return (
    <RetainedSurfaceProvider>
      <div
        className={className ? `workbench-host ${className}` : 'workbench-host'}
        data-testid="workbench-host"
        style={HOST_STYLE}
      >
        <WorkbenchStage
          {...stageProps}
          state={state}
          dispatch={dispatch}
          renderTabContent={renderTabContent}
        />
        <RetainedSurfaceHost
          resourceKeys={mountedSurfaceKeys}
          activeResourceKeys={activeSurfaceKeys}
          priorityKeys={prioritySurfaceKeys}
          deferSecondary={deferSecondarySurfaces}
          renderSurface={renderSurface}
        />
        {enableFloatingTerminal ? (
          <FloatingTerminalDrawer
            tabs={floatingTabs}
            activeTabId={activeFloatingTabId}
            open={floatingOpen}
            minimized={floatingMinimized}
            enableGlobalHotkey={false}
            onOpenChange={setFloatingOpen}
            onMinimizedChange={setFloatingMinimized}
            onSelectTab={selectFloatingTab}
            onNewTab={() => { newFloatingTab(); }}
            onCloseTab={closeFloatingTab}
            onDockToCenter={dockFloatingTabToCenter}
            renderPane={renderFloatingPane}
          />
        ) : null}
      </div>
    </RetainedSurfaceProvider>
  );
};

type ManagedWorkbenchHostProps = Omit<WorkbenchHostProps, 'controller'>;

const ManagedWorkbenchHost: React.FC<ManagedWorkbenchHostProps> = ({
  workspaceId,
  storage,
  initialTab,
  persistDebounceMs,
  defaultFloatingOpen,
  initialFloatingTabs,
  enableGlobalHotkey,
  enableNavEvents,
  ...viewProps
}) => {
  const controller = useWorkbenchController({
    workspaceId,
    storage,
    initialTab,
    persistDebounceMs,
    defaultFloatingOpen,
    initialFloatingTabs,
    enableGlobalHotkey,
    enableNavEvents,
  });
  return <WorkbenchHostView {...viewProps} controller={controller} workspaceId={workspaceId} />;
};

/** Ready-to-mount Center Workbench host uniting splits, retained surfaces, nav events, and the floating terminal. */
const WorkbenchHostInner: React.FC<WorkbenchHostProps> = ({ controller, ...rest }) => {
  if (controller) {
    return <WorkbenchHostView {...rest} controller={controller} workspaceId={rest.workspaceId} />;
  }
  return <ManagedWorkbenchHost {...rest} />;
};
export const WorkbenchHost = React.memo(WorkbenchHostInner);
WorkbenchHost.displayName = 'WorkbenchHost';
