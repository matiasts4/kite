import React, { useState, useEffect, useRef } from 'react';
import { LayoutGrid } from 'lucide-react';
import { SidebarTopChrome } from './chrome/SidebarTopChrome';

export type { WorkMode, ChatThreadSummary, WorkspaceSessionTab, SidebarProps, MenuItem, MenuHeader, ContextMenuState } from './sidebar/types';
import type { SidebarProps, ContextMenuState, MenuItem } from './sidebar/types';
import { SidebarFooter, SidebarContextMenu } from './sidebar/SidebarFooter';
import { SidebarModStrip } from './mods/SidebarModStrip';
import { SidebarTopBarSlot } from './mods/SidebarTopBarSlot';
import './mods/mods-slots.css';
import { WorkspaceRoster } from './sidebar/WorkspaceRoster';
import { SidebarAgentsBand } from './sidebar/SidebarAgentsBand';
import { SidebarFilesExplorerBand } from './sidebar/SidebarFilesExplorerBand';
import { ThreadRoster } from './sidebar/ThreadRoster';
import { SidebarUnifiedAdapter, useUnifiedSidebarPreference } from './sidebar/SidebarUnifiedAdapter';
import type { ThreadStatusFilter } from './sidebar/SidebarQuickNav';
import { PlusIcon, FolderOpenIcon, NetworkIcon } from './sidebar/sidebarIcons';
import { useMessages } from '../lib/i18n/react';
import { sidebarNavigationMessages } from '../lib/i18n/messages/sidebarNavigation';
import { openFileInCenterWorkbench } from '../lib/filePreviewNav';
import { useEffectiveLayoutStructure } from '../lib/templates/useSurfaceSlot';
import type { CustomWorkspaceStageId, WorkspaceStageId } from '../lib/stages/stageRegistry';
import { prefersReducedMotion } from '../motion/contract';
import { SidebarIconRail } from './sidebar/SidebarIconRail';
import { publishVisibleLeftSidebarWidth } from './sidebar/sidebarWidthCache';
import {
  SIDEBAR_WIDTH_STORAGE_KEY,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_ICON_RAIL_WIDTH,
  clampSidebarWidth,
  computeMaxSidebarWidth,
  readVisibleRightDockWidth,
  useActiveLayoutId,
  useSidebarWidth,
} from './sidebar/useSidebarWidth';
import { useSidebarAgentActivity } from './sidebar/useSidebarAgentActivity';
import './sidebar/sidebar-layout-modes.css';

export {
  SIDEBAR_WIDTH_STORAGE_KEY,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_ICON_RAIL_WIDTH,
  clampSidebarWidth,
  computeMaxSidebarWidth,
  readVisibleRightDockWidth,
};

// ---------------------------------------------------------------------------
// Main Sidebar Component
// ---------------------------------------------------------------------------

export type ThreadSidebarCallbacks = {
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingThreadIds?: ReadonlySet<string>;
  recentlyUpdatedTitleIds?: ReadonlySet<string>;
  titlePending?: boolean;
  onRestoreThread?: (threadId: string) => void;
  onArchiveThread?: (threadId: string) => void;
  archivedCount?: number;
  onOpenRoutines?: () => void;
};

export type SidebarRemoteThreadProps = {
  selectedRemoteThreadKey?: string | null;
  onSelectRemoteThread?: (detail: {
    nodeId: string;
    workspaceId?: string;
    threadId: string;
  }) => void;
};

const SidebarInner: React.FC<
  SidebarProps &
    ThreadSidebarCallbacks &
    SidebarRemoteThreadProps & {
      routinesOpen?: boolean;
      onOpenFile?: (relativePath: string) => void;
      activeWorkspaceStage?: WorkspaceStageId;
      onOpenWorkspaceStage?: (stage: WorkspaceStageId) => void;
    }
> = ({
  hidden = false, onRailPresenceChange, platform = 'windows', onToggleSidebar, mode, activeThreadSurface,
  workspaces, agents, threads = [], selectedWorkspaceId, onSelectWorkspace, selectedAgentId, selectedAgentThreadId = null,
  onSelectAgent, onSelectAgentThread, selectedThreadId, onSelectThread, selectedRemoteThreadKey = null, onSelectRemoteThread,
  onNewAgent,
  onAddWorkspace,
  onNewChat,
  onNewChatInWorkspace,
  onNewAgentChat,
  onCopyWorkspacePath,
  onTogglePinWorkspace,
  onTogglePinAgent,
  onTogglePinThread,
  onOpenSettings,
  appearance,
  onToggleAppearance,
  accountName = '',
  accountTier = '',
  accountTierPaid = false,
  creditsLabel = '',
  onShowModeHome,
  onConnectSsh,
  onRenameWorkspace,
  onRemoveWorkspaceFromList,
  onNewWorkspaceSession,
  onSelectWorkspaceTab,
  onCloseWorkspaceTab,
  onRenameWorkspaceTab,
  workspaceSessions,
  onDeleteAgent,
  onOpenAgentSettings,
  onInstallAgent,
  agentActivity = {},
  availability,
  onOpenArchivedChats,
  archivedCount,
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
  onMoveWorkspace,
  onMoveAgent: _onMoveAgent,
  onRegenerateTitle,
  regeneratingThreadIds,
  recentlyUpdatedTitleIds,
  titlePending = false,
  onRestoreThread,
  onOpenRoutines, onOpenTasks,
  routinesOpen = false,
  onOpenCampaigns: _onOpenCampaigns,
  campaignsOpen = false,
  campaignsReadyCount: _campaignsReadyCount = 0,
  onOpenCommandPalette,
  marketplaceOpen = false,
  onOpenMarketplace,
  onOpenTemplates: _onOpenTemplates,
  onOpenRooms: _onOpenRooms,
  onOpenAgentsHub,
  onOpenNeedsYou,
  needsYouCount: _needsYouCount,
  activeAgentNav = null,
  groupRooms: _groupRooms,
  selectedGroupId: _selectedGroupId = null,
  onSelectGroupRoom: _onSelectGroupRoom,
  onNewGroupRoom: _onNewGroupRoom,
  workspaceGitSummaries,
  runningAgentsCount,
  onRailActivitySummaryChange,
  modRuntimeData,
  onModAction,
  onOpenFile,
  activeWorkspaceStage,
  onOpenWorkspaceStage,
}) => {
  const { t } = useMessages(sidebarNavigationMessages);
  const layoutStructure = useEffectiveLayoutStructure();
  const activeLayoutId = useActiveLayoutId();
  const sidebarPosition = layoutStructure.sidebarPosition;
  const sidebarMode = layoutStructure.sidebarMode;
  const isIconRail = sidebarMode === 'icon-rail';
  const useUnifiedHierarchy = useUnifiedSidebarPreference();
  const [filesFirstThreadsOverride, setFilesFirstThreadsOverride] = useState(false);

  useEffect(() => {
    setFilesFirstThreadsOverride(false);
  }, [sidebarMode]);

  // In default unified mode, files browsing lives exclusively in the RightDock Workspace Inspector.
  const showFilesFirstExplorer =
    activeLayoutId !== 'default' && sidebarMode === 'files-first' && !filesFirstThreadsOverride;
  const selectedWorkspaceDisplayName = React.useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId)?.displayName ?? null,
    [workspaces, selectedWorkspaceId]
  );

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [threadFilter, setThreadFilter] = useState<ThreadStatusFilter>('all');
  const addBtnRef = useRef<HTMLButtonElement | null>(null);
  const [sidebarMotionPhase, setSidebarMotionPhase] = useState<'visible' | 'exiting' | 'hidden'>(() =>
    hidden ? 'hidden' : 'visible'
  );
  const [isEnteringSidebar, setIsEnteringSidebar] = useState(false);
  const prevHiddenRef = useRef(hidden);

  const {
    effectiveWidth,
    maxWidth,
    isResizing,
    handleGripPointerDown,
    handleGripKeyDown,
    handleGripDoubleClick,
  } = useSidebarWidth({
    activeLayoutId,
    layoutStructure,
    sidebarPosition,
    isIconRail,
  });

  useEffect(() => {
    const prevHidden = prevHiddenRef.current;
    prevHiddenRef.current = hidden;
    if (prevHidden === hidden) return;

    const reduced = prefersReducedMotion();
    if (!hidden) {
      setSidebarMotionPhase('visible');
      if (reduced) {
        setIsEnteringSidebar(false);
        return;
      }
      setIsEnteringSidebar(true);
      const timer = window.setTimeout(() => {
        setIsEnteringSidebar(false);
      }, 170);
      return () => window.clearTimeout(timer);
    }

    setIsEnteringSidebar(false);
    if (reduced) {
      setSidebarMotionPhase('hidden');
      return;
    }
    setSidebarMotionPhase('exiting');
    const exitTimer = window.setTimeout(() => {
      setSidebarMotionPhase('hidden');
    }, 115);
    return () => window.clearTimeout(exitTimer);
  }, [hidden]);

  const railMounted = sidebarMotionPhase !== 'hidden';
  useEffect(() => {
    onRailPresenceChange?.(railMounted);
  }, [railMounted, onRailPresenceChange]);

  useEffect(() => {
    const visibleLeftWidth =
      hidden || sidebarMotionPhase === 'hidden' || sidebarPosition === 'right'
        ? 0
        : effectiveWidth;
    publishVisibleLeftSidebarWidth(visibleLeftWidth);
    return () => {
      publishVisibleLeftSidebarWidth(undefined);
    };
  }, [hidden, sidebarMotionPhase, sidebarPosition, effectiveWidth]);

  const effectiveMode: 'code' | 'chat' = mode === 'code' ? 'code' : 'chat';
  const effectiveThreadSurface: 'thread' | 'agent' =
    activeThreadSurface ?? (mode === 'agent' ? 'agent' : 'thread');

  const {
    createdAgents,
    probedAvailability,
    setProbedAvailability,
    railActivity,
    mergedAgentActivity,
    resolvedRunningCount,
    resolvedNeedsYouAgentsCount,
    resolvedUnreadAgentsCount,
  } = useSidebarAgentActivity({
    effectiveMode,
    hidden,
    onSelectAgent,
    agentActivity,
    runningAgentsCount,
    onRailActivitySummaryChange,
  });

  // Global listener to close context menu
  useEffect(() => {
    if (!contextMenu && !addMenuOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ui-menu')) return;
      setContextMenu(null);
      setAddMenuOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setAddMenuOpen(false);
      }
    };

    const handleCloseMenu = () => {
      setContextMenu(null);
      setAddMenuOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleCloseMenu);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleCloseMenu);
    };
  }, [contextMenu, addMenuOpen]);

  const headingTitle = effectiveMode === 'code' ? t('workspacesHeading') : t('threadsHeading');
  const addTitle = effectiveMode === 'code' ? t('addWorkspace') : t('newThread');
  const commandShortcut =
    typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent)
      ? '⌘K'
      : 'Ctrl+K';

  const handleOpenRoutinesClick = React.useCallback(() => {
    if (onOpenRoutines) {
      onOpenRoutines();
    } else {
      window.dispatchEvent(
        new CustomEvent('kite:op-request', {
          detail: {
            reqId: 'sidebar-routines',
            kind: 'navigate-view',
            payload: { view: 'routines' },
          },
        })
      );
    }
  }, [onOpenRoutines]);

  const handleOpenModFile = React.useCallback(
    (relativePath: string) => {
      if (onOpenFile) {
        onOpenFile(relativePath);
        return;
      }
      openFileInCenterWorkbench({
        path: relativePath,
        workspaceId: selectedWorkspaceId,
        preview: true,
      });
    },
    [onOpenFile, selectedWorkspaceId]
  );

  const openNewAgent = React.useCallback(() => {
    window.dispatchEvent(new CustomEvent('studio-new-agent'));
    onNewAgent();
  }, [onNewAgent]);

  const handleCloseContextMenu = React.useCallback(() => {
    setContextMenu(null);
    setAddMenuOpen(false);
  }, []);

  const handleReturnToStageHome = React.useMemo(
    () =>
      onOpenWorkspaceStage
        ? (stageId: CustomWorkspaceStageId) => onOpenWorkspaceStage(stageId)
        : undefined,
    [onOpenWorkspaceStage],
  );

  const effectiveSelectedAgentThreadId =
    effectiveThreadSurface === 'agent' && !routinesOpen && !marketplaceOpen
      ? selectedAgentThreadId
      : null;

  const isAgentSurfaceActive =
    effectiveThreadSurface === 'agent' &&
    !routinesOpen &&
    !campaignsOpen &&
    !marketplaceOpen &&
    activeAgentNav !== 'templates' &&
    activeAgentNav !== 'rooms' &&
    activeAgentNav !== 'hub';

  const renderAgentsBand = React.useCallback(
    ({ searchQuery }: { searchQuery: string }) => (
      <SidebarAgentsBand
        agents={agents}
        createdAgents={createdAgents}
        selectedAgentId={selectedAgentId}
        selectedAgentThreadId={effectiveSelectedAgentThreadId}
        isAgentSurfaceActive={isAgentSurfaceActive}
        onSelectAgent={onSelectAgent}
        onSelectAgentThread={onSelectAgentThread}
        onNewAgent={openNewAgent}
        onNewAgentChat={onNewAgentChat}
        onTogglePinAgent={onTogglePinAgent}
        onDeleteAgent={onDeleteAgent}
        onOpenAgentSettings={onOpenAgentSettings}
        onInstallAgent={onInstallAgent}
        availability={availability}
        probedAvailability={probedAvailability}
        onUpdateAvailability={setProbedAvailability}
        agentActivity={agentActivity}
        railActivity={railActivity}
        onOpenMenu={setContextMenu}
        contextMenuTargetId={contextMenu?.targetId}
        searchQuery={searchQuery}
        activeAgentNav={activeAgentNav}
        onOpenNeedsYou={onOpenNeedsYou}
        onOpenAgentsHub={onOpenAgentsHub}
        resizableSplit
      />
    ),
    [
      agents,
      createdAgents,
      selectedAgentId,
      effectiveSelectedAgentThreadId,
      isAgentSurfaceActive,
      onSelectAgent,
      onSelectAgentThread,
      openNewAgent,
      onNewAgentChat,
      onTogglePinAgent,
      onDeleteAgent,
      onOpenAgentSettings,
      onInstallAgent,
      availability,
      probedAvailability,
      setProbedAvailability,
      agentActivity,
      railActivity,
      contextMenu?.targetId,
      activeAgentNav,
      onOpenNeedsYou,
      onOpenAgentsHub,
    ],
  );

  const handleAddClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (effectiveMode === 'code') {
      // Toggle menu for Local Folder, SSH
      const rect = e.currentTarget.getBoundingClientRect();
      setContextMenu({
        x: rect.left,
        y: rect.bottom + 4,
        sections: [
          [
            {
              id: 'local',
              title: t('localFolderEllipsis'),
              icon: <FolderOpenIcon size={14} />,
              action: () => {
                setContextMenu(null);
                setAddMenuOpen(false);
                onAddWorkspace();
              },
            },
            onConnectSsh
              ? {
                  id: 'ssh',
                  title: t('connectViaSshEllipsis'),
                  icon: <NetworkIcon size={14} />,
                  action: () => {
                    setContextMenu(null);
                    setAddMenuOpen(false);
                    onConnectSsh();
                  },
                }
              : null,
          ].filter(Boolean) as MenuItem[],
        ],
      });
      setAddMenuOpen(true);
    } else {
      onNewChat();
    }
  };

  const isSidebarHiddenInDom = sidebarMotionPhase === 'hidden';
  const isSidebarExiting = sidebarMotionPhase === 'exiting';

  return (
    <>
      {isResizing && <div className="sidebar-resize-overlay" aria-hidden="true" />}
      <aside
        hidden={isSidebarHiddenInDom}
        aria-hidden={isSidebarHiddenInDom || isSidebarExiting || undefined}
        className={`sidebar${isResizing ? ' sidebar--resizing' : ''}${
          isIconRail ? ' sidebar--icon-rail' : ''
        }${isEnteringSidebar ? ' sidebar--entering' : ''}${
          isSidebarExiting ? ' sidebar--exiting' : ''
        }`}
        data-testid="sidebar"
        data-sidebar-position={sidebarPosition}
        data-sidebar-mode={sidebarMode}
        data-motion-dir={sidebarPosition === 'right' ? 'panel-right' : 'panel-left'}
        style={
          {
            '--sidebar-width': `${effectiveWidth}px`,
            width: `${effectiveWidth}px`,
          } as React.CSSProperties
        }
      >
          {isIconRail ? (
            <SidebarIconRail
              hidden={hidden}
              sidebarPosition={sidebarPosition}
              effectiveMode={effectiveMode}
              effectiveThreadSurface={effectiveThreadSurface}
              headingTitle={headingTitle}
              addTitle={addTitle}
              commandShortcut={commandShortcut}
              stagePreset={layoutStructure.stagePreset}
              activeWorkspaceStage={activeWorkspaceStage}
              onOpenWorkspaceStage={onOpenWorkspaceStage}
              workspaces={workspaces}
              threads={threads}
              agents={agents}
              selectedWorkspaceId={selectedWorkspaceId ?? null}
              selectedThreadId={selectedThreadId ?? null}
              selectedAgentId={selectedAgentId}
              workspaceGitSummaries={workspaceGitSummaries}
              mergedAgentActivity={mergedAgentActivity}
              resolvedNeedsYouAgentsCount={resolvedNeedsYouAgentsCount}
              resolvedRunningCount={resolvedRunningCount}
              resolvedUnreadAgentsCount={resolvedUnreadAgentsCount}
              routinesOpen={routinesOpen}
              marketplaceOpen={marketplaceOpen}
              activeAgentNav={activeAgentNav}
              appearance={appearance}
              onToggleSidebar={onToggleSidebar}
              onAddClick={handleAddClick}
              onOpenCommandPalette={onOpenCommandPalette}
              onSelectThread={onSelectThread}
              onSelectWorkspace={onSelectWorkspace}
              onNewChat={onNewChat}
              onNewChatInWorkspace={onNewChatInWorkspace}
              onSelectAgent={onSelectAgent}
              onOpenAgentsHub={onOpenAgentsHub}
              onOpenRoutines={onOpenRoutines}
              onOpenRoutinesClick={handleOpenRoutinesClick}
              onOpenMarketplace={onOpenMarketplace}
              onOpenArchivedChats={onOpenArchivedChats}
              onToggleAppearance={onToggleAppearance}
              onOpenSettings={onOpenSettings}
            />
          ) : (
            <>
              <SidebarTopChrome platform={platform} sidebarVisible={!hidden} sidebarPosition={sidebarPosition} onToggleSidebar={onToggleSidebar} />
              <section aria-labelledby="rail-heading" className="sidebar__primary">
                {effectiveMode === 'chat' ? (
                  <h2 id="rail-heading" className="sr-only">
                    {headingTitle}
                  </h2>
                ) : (
                  <div className="sidebar__section-heading">
                    <button className="sidebar__heading-button" onClick={onShowModeHome} type="button">
                      <span id="rail-heading">{headingTitle}</span>
                    </button>
                    <button
                      ref={addBtnRef}
                      aria-label={addTitle}
                      className="sidebar__add"
                      onClick={handleAddClick}
                      title={addTitle}
                      type="button"
                    >
                      <PlusIcon size={13} strokeWidth={2.4} />
                    </button>
                  </div>
                )}

                <SidebarTopBarSlot
                  workspaceId={selectedWorkspaceId}
                  effectiveMode={effectiveMode}
                  onAction={onModAction}
                />

                <div className="sidebar__list">
                  {activeLayoutId !== 'default' && sidebarMode === 'files-first' && filesFirstThreadsOverride && (
                    <div className="sidebar__files-return-row">
                      <button
                        type="button"
                        className="sfe-switch-btn sidebar__files-return-btn"
                        data-testid="sidebar-threads-to-files"
                        onClick={() => setFilesFirstThreadsOverride(false)}
                      >
                        <FolderOpenIcon size={12} />
                        <span>{t('files')}</span>
                      </button>
                    </div>
                  )}

                  {useUnifiedHierarchy ? (
                    <SidebarUnifiedAdapter
                      workspaces={workspaces} threads={threads} workspaceSessions={workspaceSessions}
                      workspaceGitSummaries={workspaceGitSummaries} agents={agents}
                      mergedAgentActivity={mergedAgentActivity} selectedThreadId={selectedThreadId}
                      selectedAgentId={selectedAgentId} routinesOpen={routinesOpen}
                      onOpenCommandPalette={onOpenCommandPalette} onOpenTasks={onOpenTasks}
                      onOpenRoutines={handleOpenRoutinesClick} onSelectAgent={onSelectAgent}
                      onNewAgent={openNewAgent} onSelectThread={onSelectThread}
                      onSelectWorkspaceTab={onSelectWorkspaceTab} onNewChat={onNewChat}
                      onNewChatInWorkspace={onNewChatInWorkspace} onNewWorkspaceSession={onNewWorkspaceSession}
                    />
                  ) : showFilesFirstExplorer ? (
                    <SidebarFilesExplorerBand
                      workspaceId={selectedWorkspaceId}
                      workspaceName={selectedWorkspaceDisplayName}
                      onOpenFile={handleOpenModFile}
                      onSwitchToThreads={() => setFilesFirstThreadsOverride(true)}
                    />
                  ) : (
                    <>
                      {/* ======================= CODE MODE ======================= */}
                      {effectiveMode === 'code' && (
                        <WorkspaceRoster
                          workspaces={workspaces}
                          selectedWorkspaceId={selectedWorkspaceId ?? null}
                          onSelectWorkspace={onSelectWorkspace}
                          onCopyWorkspacePath={onCopyWorkspacePath}
                          onTogglePinWorkspace={onTogglePinWorkspace}
                          onRenameWorkspace={onRenameWorkspace}
                          onRemoveWorkspaceFromList={onRemoveWorkspaceFromList}
                          onMoveWorkspace={onMoveWorkspace}
                          onNewWorkspaceSession={onNewWorkspaceSession}
                          onSelectWorkspaceTab={onSelectWorkspaceTab}
                          onCloseWorkspaceTab={onCloseWorkspaceTab}
                          onRenameWorkspaceTab={onRenameWorkspaceTab}
                          workspaceSessions={workspaceSessions}
                          gitSummaries={workspaceGitSummaries}
                          onAddWorkspace={onAddWorkspace}
                          onConnectSsh={onConnectSsh}
                        />
                      )}

                      {/* ======================= UNIFIED THREAD + AGENTS MODE ======================= */}
                      {effectiveMode === 'chat' && (
                        <ThreadRoster
                          {...({
                            selectedRemoteThreadKey,
                            onSelectRemoteThread,
                          } as Record<string, unknown>)}
                          threads={threads}
                          workspaces={workspaces}
                          workspaceGitSummaries={workspaceGitSummaries}
                          selectedThreadId={
                            effectiveThreadSurface === 'thread' &&
                            !routinesOpen &&
                            !marketplaceOpen &&
                            !selectedRemoteThreadKey
                              ? selectedThreadId
                              : null
                          }
                          onSelectThread={onSelectThread}
                          onNewChat={onNewChat}
                          onNewChatInWorkspace={onNewChatInWorkspace}
                          onAddWorkspace={onAddWorkspace}
                          onCopyWorkspacePath={onCopyWorkspacePath}
                          onTogglePinWorkspace={onTogglePinWorkspace}
                          onRenameWorkspace={onRenameWorkspace}
                          onRemoveWorkspaceFromList={onRemoveWorkspaceFromList}
                          onMoveWorkspace={onMoveWorkspace}
                          onTogglePinThread={onTogglePinThread}
                          onRenameThread={onRenameThread}
                          onArchiveThread={onArchiveThread}
                          onDeleteThread={onDeleteThread}
                          onRestoreThread={onRestoreThread}
                          onRegenerateTitle={onRegenerateTitle}
                          regeneratingThreadIds={regeneratingThreadIds}
                          recentlyUpdatedTitleIds={recentlyUpdatedTitleIds}
                          titlePending={titlePending}
                          onOpenArchivedChats={onOpenArchivedChats}
                          archivedCount={archivedCount}
                          onOpenMenu={setContextMenu}
                          contextMenuTargetId={contextMenu?.targetId}
                          statusFilter={threadFilter}
                          onStatusFilterChange={setThreadFilter}
                          onOpenRoutines={handleOpenRoutinesClick}
                          routinesOpen={routinesOpen}
                          renderAgentsBand={renderAgentsBand}
                        />
                      )}
                    </>
                  )}
                </div>

                {onOpenMarketplace ? (
                  <div className="sidebar__nav-footer">
                    <button
                      type="button"
                      className={`chat-rail__more sidebar__routines-button${
                        marketplaceOpen ? ' sidebar__routines-button--active' : ''
                      }`}
                      data-testid="sidebar-nav-marketplace"
                      aria-label={t('customizations')}
                      aria-pressed={marketplaceOpen}
                      onClick={onOpenMarketplace}
                    >
                      <LayoutGrid size={13} aria-hidden="true" />
                      <span>{t('customizations')}</span>
                    </button>
                  </div>
                ) : null}
              </section>

              {/* Region Mod Host for enabled sidebar.mod-dock mods (returns null when empty on default) */}
              <SidebarModStrip
                data={modRuntimeData}
                onAction={onModAction}
                workspaceId={selectedWorkspaceId}
                threadId={selectedThreadId}
                onOpenFile={handleOpenModFile}
                effectiveMode={effectiveMode}
              />

              {/* Compact Sidebar Utility Footer */}
              <SidebarFooter
                accountName={accountName}
                accountTier={accountTier}
                accountTierPaid={accountTierPaid}
                creditsLabel={creditsLabel}
                appearance={appearance}
                onToggleAppearance={onToggleAppearance}
                onOpenSettings={onOpenSettings}
                onOpenCommandPalette={onOpenCommandPalette}
                runningAgentsCount={resolvedRunningCount}
                workspaceId={selectedWorkspaceId}
                effectiveMode={effectiveMode}
                onModAction={onModAction}
                activeWorkspaceStage={activeWorkspaceStage}
                onReturnToStageHome={handleReturnToStageHome}
              />
            </>
          )}

          {/* Context Menu / Add Popup Menu Overlay */}
          <SidebarContextMenu
            contextMenu={contextMenu}
            onClose={handleCloseContextMenu}
          />

          {!isIconRail && (
            <hr
              role="separator"
              className="sidebar__grip"
              aria-label={t('resizeSidebar')}
              aria-orientation="vertical"
              aria-valuemin={SIDEBAR_MIN_WIDTH}
              aria-valuemax={maxWidth}
              aria-valuenow={effectiveWidth}
              data-dragging={isResizing ? 'true' : undefined}
              tabIndex={0}
              onPointerDown={handleGripPointerDown}
              onKeyDown={handleGripKeyDown}
              onDoubleClick={handleGripDoubleClick}
            />
          )}
      </aside>
    </>
  );
};

export const Sidebar = React.memo(SidebarInner);
