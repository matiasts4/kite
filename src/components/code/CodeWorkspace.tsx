import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { Workspace, AgentProfile } from '../../types';
import type { WorkspaceSessionTab } from '../sidebar/types';
import { invokeCommand, copyWorkspacePath } from '../../lib/ipc';
import { TerminalView } from '../views/TerminalView';
import { NewSessionPane } from './NewSessionPane';
import { CodeHome } from './CodeHome';
import { WorkspaceEmptyLauncher } from './WorkspaceEmptyLauncher';
import { CODE_LAUNCH_ENGINES } from './engineCatalog';
import { CodePaneNewMenu } from './CodePaneMenu';
import { PaneNodeRenderer, type TerminalStatus } from './PaneNodeRenderer';
import { AgentPaneResumeModal } from '../modals/AgentPaneResumeModal';
import { AccountSwitcherModal } from '../quota/AccountSwitcherModal';
import { subscriptionQuotaManager } from '../../lib/quota/quotaManager';
import { FolderIcon, PlusIcon } from './codeIcons';
import { getAllLeaves, findLeaf, type PaneDropEdge } from './treeUtils';
import { PaneDragOverlay } from './PaneDragOverlay';
import { CodeWorkbenchTabBar } from './CodeWorkbenchTabBar';
import { readWorkspaceChanges } from '../../lib/ipc/git';
import { openDiffsInRightDock } from '../../lib/diffPreviewNav';
import type {
  PaneAxis,
  PaneNode,
  PaneLeaf,
  PaneOccupantTerminal,
  AgentEngineDescriptor,
} from './types';
import '../views/workspaces.css';
import './code-workbench.css';
import { startAgentInboxPolling } from '../../lib/agentInboxLoop';
import {
  getActiveAgentTerminals,
  isPlainShellEngine,
  markTerminalRead,
  type ActiveAgentTerminal,
} from '../../lib/terminalRegistry';
import { AGENT_CODENAMES, getNextAgentName, cleanAgentTitle } from '../../lib/agentNames';
import { collectActiveAgentNames } from './workspaceUtils';
import { useWorkspaceLayoutState } from './useWorkspaceLayoutState';
import { useWorkspaceEventListeners } from './useWorkspaceEventListeners';
import { WorkspaceNotices } from './WorkspaceNotices';
import { useMessages } from '../../lib/i18n';
import { codeTerminalMessages } from '../../lib/i18n/messages/codeTerminal';

export { AGENT_CODENAMES, getNextAgentName, cleanAgentTitle, collectActiveAgentNames };

export function isCodeWorkspaceLayerActive(el: Element | null): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return false;
  }
  if (!el || !el.isConnected) return false;
  if (el.closest('[aria-hidden="true"], .mode-layer--hidden')) return false;
  const modeLayer = el.closest('.mode-layer');
  if (modeLayer) {
    if (!modeLayer.classList.contains('mode-layer--visible')) return false;
    if (modeLayer instanceof HTMLElement && modeLayer.style.display === 'none') return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      if (window.getComputedStyle(modeLayer).display === 'none') return false;
    }
  }
  return true;
}

export interface CodeWorkspaceProps {
  workspaces: Workspace[];
  selectedWorkspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onRefresh: () => Promise<void> | void;
  onAddWorkspace?: () => Promise<void> | void;
  onConnectSsh?: () => void;
  agents?: AgentProfile[];
  selectedAgentId?: string | null;
  availability?: Record<string, boolean>;
  onSessionsChange?: (
    workspaceId: string,
    sessions: WorkspaceSessionTab[]
  ) => void;
  requestedTabId?: string | null;
  onTabRequestedHandled?: () => void;
  newSessionRequest?: number;
}

const CodeWorkspaceInner: React.FC<CodeWorkspaceProps> = ({
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onRefresh,
  onAddWorkspace,
  onConnectSsh,
  agents = [],
  selectedAgentId = null,
  availability,
  onSessionsChange,
  requestedTabId = null,
  onTabRequestedHandled,
  newSessionRequest = 0,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  const selectedWorkspace =
    workspaces.find((w) => w.id === selectedWorkspaceId) || workspaces[0] || null;

  const availableEngines: AgentEngineDescriptor[] = useMemo(() => {
    return CODE_LAUNCH_ENGINES.map((eng) => ({
      ...eng,
      isAvailable: availability ? availability[eng.wireId] ?? false : true,
    }));
  }, [availability]);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const headerNewBtnRef = useRef<HTMLButtonElement | null>(null);
  const workspaceCwdRef = useRef<string | null>(null);
  const terminalSlotsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const spotlightTimerRef = useRef<any>(null);

  const [composerOpen, setComposerOpen] = useState(false);
  const [renamingLeafId, setRenamingLeafId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [paneMenuOpenLeafId, setPaneMenuOpenLeafId] = useState<string | null>(null);
  const [paneMenuKind, setPaneMenuKind] = useState<'actions' | 'new' | null>(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);

  const [isAddingWs, setIsAddingWs] = useState(false);
  const [spotlightLeafId, setSpotlightLeafId] = useState<string | null>(null);
  const [terminalStatus, setTerminalStatus] = useState<
    Record<string, 'idle' | 'working' | 'needsInput' | 'done' | 'failed'>
  >(() => {
    const initial: Record<string, 'idle' | 'working' | 'needsInput' | 'done' | 'failed'> = {};
    for (const term of getActiveAgentTerminals()) {
      if (isPlainShellEngine(term.engine)) continue;
      initial[term.sessionId] =
        term.state === 'working'
          ? 'working'
          : term.state === 'waitingForYou'
            ? 'needsInput'
            : term.state === 'done'
              ? 'done'
              : 'idle';
    }
    return initial;
  });

  useEffect(() => {
    const mapAgentState = (state?: string, engine?: string | null): TerminalStatus | null => {
      if (isPlainShellEngine(engine)) return null;
      if (state === 'working') return 'working';
      if (state === 'waitingForYou') return 'needsInput';
      if (state === 'done') return 'done';
      if (state === 'idle' || state === 'exited') return 'idle';
      return null;
    };

    const onTerminalAgentUpdate = (event: Event) => {
      const detail = (event as CustomEvent<Partial<ActiveAgentTerminal>>).detail;
      const sid = detail?.sessionId;
      if (!sid) return;
      const mapped = mapAgentState(detail?.state, detail?.engine);
      if (mapped === null) {
        if (detail?.state === 'exited') {
          setTerminalStatus((prev) => (prev[sid] === 'idle' || !(sid in prev) ? prev : { ...prev, [sid]: 'idle' }));
        }
        return;
      }
      setTerminalStatus((prev) => (prev[sid] === mapped ? prev : { ...prev, [sid]: mapped }));
    };

    window.addEventListener('kite:terminal-agent-update', onTerminalAgentUpdate);
    return () => window.removeEventListener('kite:terminal-agent-update', onTerminalAgentUpdate);
  }, []);
  const [resumeModalPane, setResumeModalPane] = useState<{
    paneId: string;
    engine: string;
    title?: string;
  } | null>(null);
  const [accountSwitcherProvider, setAccountSwitcherProvider] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [changedFilesCount, setChangedFilesCount] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    const wsId = selectedWorkspace?.id;
    if (!wsId) {
      setGitBranch(null);
      setChangedFilesCount(0);
      return;
    }

    const fetchGitStatus = async () => {
      try {
        const changes = await readWorkspaceChanges(wsId);
        if (cancelled) return;
        if (changes && changes.isRepo) {
          setGitBranch(changes.branch || null);
          setChangedFilesCount(Array.isArray(changes.files) ? changes.files.length : 0);
        } else {
          setGitBranch(null);
          setChangedFilesCount(0);
        }
      } catch (err) {
        console.warn('[CodeWorkspace] Failed to read workspace git changes:', err);
        if (!cancelled) {
          setGitBranch(null);
          setChangedFilesCount(0);
        }
      }
    };

    void fetchGitStatus();
    const handleWindowFocus = () => {
      void fetchGitStatus();
    };
    window.addEventListener('focus', handleWindowFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [selectedWorkspace?.id]);

  useEffect(() => {
    const onOpenSwitcher = (e: Event) => {
      const prov = (e as CustomEvent<{ provider?: string }>)?.detail?.provider || 'antigravity';
      setAccountSwitcherProvider({
        id: prov,
        label: prov === 'antigravity' ? 'Antigravity' : prov,
      });
    };
    window.addEventListener('kite:open-account-switcher', onOpenSwitcher);
    return () => window.removeEventListener('kite:open-account-switcher', onOpenSwitcher);
  }, []);

  const {
    layout,
    latestLayoutRef,
    activeTab,
    focusedLeafId,
    setFocusedLeafId,
    operationError,
    setOperationError,
    persistenceWarning,
    failedSaveAttempts,
    persistLayout,
    handleFocusLeaf,
    handleEqualize,
    handleSwap,
    handleSwapLeaves,
    handleMoveLeaf,
    handleExtractLeafToTab,
    handleRenameLeaf,
    handleCloseLeaf,
    handleCloseTab,
    handleToggleFullscreen,
    handleLaunchTerminal,
    handleLaunchAgent,
    handleLaunchMultiSeat,
    handleSplitLeaf,
    handleDividerPointerDown,
    handleApplyPaneSessionKey,
  } = useWorkspaceLayoutState({
    selectedWorkspace,
    canvasRef,
    containerRef,
    onSessionsChange,
    requestedTabId,
    onTabRequestedHandled,
    terminalStatus,
  });

  useEffect(() => {
    const resolveFocusedSessionId = (): string | null => {
      if (!activeTab) return null;
      const leafId = focusedLeafId || activeTab.focusedLeafId || getAllLeaves(activeTab.root)[0]?.id || null;
      if (!leafId) return null;
      const leaf = findLeaf(activeTab.root, leafId);
      return leaf?.occupant.kind === 'terminal' ? leaf.occupant.sessionId : null;
    };

    const syncFocusedTerminal = () => {
      const sid = resolveFocusedSessionId();
      window.dispatchEvent(
        new CustomEvent('kite:active-terminal-changed', { detail: { sessionId: sid } }),
      );
      if (!sid) return;
      if (typeof document !== 'undefined') {
        if (document.hidden || document.visibilityState === 'hidden') return;
        if (typeof document.hasFocus === 'function' && !document.hasFocus()) return;
      }
      markTerminalRead(sid);
    };

    syncFocusedTerminal();
    window.addEventListener('focus', syncFocusedTerminal);
    document.addEventListener('visibilitychange', syncFocusedTerminal);
    return () => {
      window.removeEventListener('focus', syncFocusedTerminal);
      document.removeEventListener('visibilitychange', syncFocusedTerminal);
    };
  }, [activeTab, focusedLeafId]);

  const handleSelectTab = useCallback(
    (tabId: string) => {
      const current = latestLayoutRef.current;
      const targetTab = current.tabs.find((t) => t.id === tabId);
      if (!targetTab) return;
      const targetLeafId =
        targetTab.focusedLeafId || getAllLeaves(targetTab.root)[0]?.id || null;
      setFocusedLeafId(targetLeafId);
      void persistLayout({
        ...current,
        activeTabId: tabId,
        fullscreenLeafId: null,
      });
    },
    [latestLayoutRef, persistLayout, setFocusedLeafId]
  );

  const handleWorkbenchSplit = useCallback(
    (axis: PaneAxis, engine?: { id: string; name: string }) => {
      if (!activeTab) return;
      const targetLeafId = focusedLeafId || getAllLeaves(activeTab.root)[0]?.id;
      if (!targetLeafId) return;
      handleSplitLeaf(targetLeafId, axis, engine);
    },
    [activeTab, focusedLeafId, handleSplitLeaf]
  );

  const [activeDrag, setActiveDrag] = useState<{
    sourceLeafId: string;
    sourceTitle?: string;
    startX: number;
    startY: number;
  } | null>(null);

  const handlePaneDragStart = useCallback((leafId: string, e: React.PointerEvent) => {
    if (!activeTab || layout.fullscreenLeafId) return;
    const allLeaves = getAllLeaves(activeTab.root);
    if (allLeaves.length < 2) return;
    const leaf = findLeaf(activeTab.root, leafId);
    const title = leaf
      ? leaf.occupant.kind === "terminal"
        ? leaf.occupant.label || leaf.occupant.runtime?.workTitle || leaf.occupant.runtime?.displayName || "Terminal"
        : leaf.occupant.title || "Thread"
      : "Terminal";
    setActiveDrag({
      sourceLeafId: leafId,
      sourceTitle: title,
      startX: e.clientX,
      startY: e.clientY,
    });
  }, [activeTab, layout.fullscreenLeafId]);

  const handleDrop = useCallback((
    sourceLeafId: string,
    targetLeafId: string,
    edge: PaneDropEdge | null
  ) => {
    setActiveDrag(null);
    if (edge === null) {
      handleSwapLeaves(sourceLeafId, targetLeafId);
    } else {
      handleMoveLeaf(sourceLeafId, targetLeafId, edge);
    }
  }, [handleSwapLeaves, handleMoveLeaf]);


  useWorkspaceEventListeners({
    selectedWorkspace,
    latestLayoutRef,
    persistLayout,
    canvasRef,
    onSelectWorkspace,
    focusedLeafId,
    setFocusedLeafId,
    setSpotlightLeafId,
    spotlightTimerRef,
    paneMenuOpenLeafId,
    setPaneMenuOpenLeafId,
    setPaneMenuKind,
    headerMenuOpen,
    setHeaderMenuOpen,
    renamingLeafId,
    setRenamingLeafId,
    handleCloseLeaf,
    handleCloseTab,
    handleEqualize,
    handleSplitLeaf,
    handleToggleFullscreen,
    fullscreenLeafId: layout.fullscreenLeafId,
    handleLaunchTerminal,
    handleLaunchAgent,
  });

  const getOrCreateTerminalSlotHost = useCallback((leafId: string): HTMLDivElement => {
    let host = terminalSlotsRef.current.get(leafId);
    if (!host) {
      host = document.createElement('div');
      host.className = 'terminal-portal-slot-host';
      host.style.width = '100%';
      host.style.height = '100%';
      host.style.display = 'flex';
      host.style.flexDirection = 'column';
      host.style.flex = '1 1 auto';
      host.style.minWidth = '0';
      host.style.minHeight = '0';
      terminalSlotsRef.current.set(leafId, host);
    }
    return host;
  }, []);

  const handleRegisterTerminalSlot = useCallback(
    (leafId: string, bodyEl: HTMLDivElement | null) => {
      if (!bodyEl) return;
      const host = getOrCreateTerminalSlotHost(leafId);
      if (host.parentElement !== bodyEl) {
        bodyEl.appendChild(host);
      }
    },
    [getOrCreateTerminalSlotHost]
  );

  useEffect(() => {
    let cancelled = false;
    if (!selectedWorkspace?.id) {
      workspaceCwdRef.current = null;
      return;
    }
    void copyWorkspacePath(selectedWorkspace.id)
      .then((folderPath) => {
        if (!cancelled) workspaceCwdRef.current = folderPath;
      })
      .catch(() => {
        if (!cancelled) workspaceCwdRef.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, [selectedWorkspace?.id]);

  useEffect(() => {
    return startAgentInboxPolling(() => workspaceCwdRef.current, {
      isActive: () => isCodeWorkspaceLayerActive(canvasRef.current ?? containerRef.current),
      hasActiveAgents: () => getActiveAgentTerminals().length > 0,
    });
  }, [selectedWorkspace?.id]);

  const hasActiveWorkspace = Boolean(selectedWorkspace && workspaces.length > 0);
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const w = window as unknown as {
        __kiteCodeWorkspaceMounted?: boolean;
        __kiteHasActiveWorkspace?: boolean;
      };
      w.__kiteHasActiveWorkspace = hasActiveWorkspace;
      w.__kiteCodeWorkspaceMounted = hasActiveWorkspace;
      window.dispatchEvent(
        new CustomEvent(
          hasActiveWorkspace ? 'kite:code-workspace-ready' : 'kite:code-workspace-no-workspace'
        )
      );
    }
    return () => {
      if (typeof window !== 'undefined') {
        const w = window as unknown as {
          __kiteCodeWorkspaceMounted?: boolean;
          __kiteHasActiveWorkspace?: boolean;
        };
        w.__kiteCodeWorkspaceMounted = false;
        delete w.__kiteHasActiveWorkspace;
      }
    };
  }, [hasActiveWorkspace]);

  const allTerminalLeaves = useMemo(() => {
    const list: Array<{ leaf: PaneLeaf; tabId: string; isActiveTab: boolean }> = [];
    const resolvedActiveId =
      layout.tabs.find((t) => t.id === layout.activeTabId)?.id ||
      layout.tabs[0]?.id ||
      null;
    for (const tab of layout.tabs) {
      const leaves = getAllLeaves(tab.root);
      for (const leaf of leaves) {
        if (leaf.occupant.kind === 'terminal') {
          list.push({
            leaf,
            tabId: tab.id,
            isActiveTab: tab.id === resolvedActiveId,
          });
        }
      }
    }
    return list;
  }, [layout.tabs, layout.activeTabId]);

  useEffect(() => {
    const activeIds = new Set(allTerminalLeaves.map((item) => item.leaf.id));
    for (const [leafId, hostEl] of terminalSlotsRef.current.entries()) {
      if (!activeIds.has(leafId)) {
        hostEl.remove();
        terminalSlotsRef.current.delete(leafId);
      }
    }
  }, [allTerminalLeaves]);

  useEffect(() => {
    if (newSessionRequest > 0) setComposerOpen(true);
  }, [newSessionRequest]);

  // Close context menu on click outside
  useEffect(() => {
    if (!paneMenuOpenLeafId && !headerMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.code-pane-menu') || target?.closest('[data-pane-menu-trigger]')) {
        return;
      }
      setPaneMenuOpenLeafId(null);
      setPaneMenuKind(null);
      setHeaderMenuOpen(false);
    };
    const timer = window.setTimeout(() => {
      window.addEventListener('pointerdown', handleOutside);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', handleOutside);
    };
  }, [paneMenuOpenLeafId, headerMenuOpen]);

  const handleAddWorkspaceClick = async () => {
    if (onAddWorkspace) {
      await onAddWorkspace();
      return;
    }
    setIsAddingWs(true);
    try {
      const created = await invokeCommand<Workspace | null>('add_workspace', {
        supportedSchemaVersion: 1,
      });
      if (created && created.id) {
        onSelectWorkspace(created.id);
      }
      await onRefresh();
    } catch (err) {
      console.error('Failed to enroll workspace:', err);
    } finally {
      setIsAddingWs(false);
    }
  };

  if (!selectedWorkspace || workspaces.length === 0) {
    return (
      <CodeHome
        onAddWorkspace={() => void handleAddWorkspaceClick()}
        onConnectSsh={onConnectSsh}
        isAdding={isAddingWs}
      />
    );
  }

  const renderEmptyLauncher = () => (
    <WorkspaceEmptyLauncher
      workspace={selectedWorkspace}
      availableEngines={availableEngines}
      onLaunchAgent={handleLaunchAgent}
      onLaunchTerminal={handleLaunchTerminal}
      onLaunchMore={() => setComposerOpen(true)}
    />
  );

  const renderPaneNode = (node: PaneNode): React.ReactNode => {
    return (
      <PaneNodeRenderer
        node={node}
        fullscreenLeafId={layout.fullscreenLeafId}
        focusedLeafId={focusedLeafId}
        spotlightLeafId={spotlightLeafId}
        paneMenuOpenLeafId={paneMenuOpenLeafId}
        paneMenuKind={paneMenuKind}
        renamingLeafId={renamingLeafId}
        renameValue={renameValue}
        terminalStatus={terminalStatus}
        availableEngines={availableEngines}
        selectedWorkspace={selectedWorkspace}
        activeTab={activeTab}
        agents={agents}
        selectedAgentId={selectedAgentId}
        onFocusLeaf={handleFocusLeaf}
        onOpenMenu={(leafId, kind) => {
          setPaneMenuOpenLeafId(leafId);
          setPaneMenuKind(kind);
        }}
        onCloseMenu={() => {
          setPaneMenuOpenLeafId(null);
          setPaneMenuKind(null);
        }}
        onToggleFullscreen={handleToggleFullscreen}
        onClosePane={handleCloseLeaf}
        onSplit={handleSplitLeaf}
        onSwap={handleSwap}
        onExtractToTab={handleExtractLeafToTab}
        onEqualize={handleEqualize}
        onStartRename={(leafId, current) => { setRenamingLeafId(leafId); setRenameValue(current); }}
        onChangeRename={setRenameValue}
        onCommitRename={(leafId, val) => { handleRenameLeaf(leafId, val); setRenamingLeafId(null); }}
        onCancelRename={() => setRenamingLeafId(null)}
        onLaunchTerminal={() => handleLaunchTerminal()}
        onLaunchAgent={handleLaunchAgent}
        onNewSession={() => setComposerOpen(true)}
        onDividerPointerDown={handleDividerPointerDown}
        onSetTerminalStatus={(sessionId, mapped) => {
          setTerminalStatus((prev) => (prev[sessionId] === mapped ? prev : { ...prev, [sessionId]: mapped }));
        }}
        onResumePrevious={(leafId, engine, title) => {
          setResumeModalPane({ paneId: leafId, engine, title });
        }}
        onRegisterTerminalSlot={handleRegisterTerminalSlot}
        onDragGripPointerDown={handlePaneDragStart}
        onOpenAccountSwitcher={(prov) =>
          setAccountSwitcherProvider({
            id: prov,
            label: prov === 'antigravity' ? 'Antigravity' : prov,
          })
        }
      />
    );
  };

  if (composerOpen) {
    return (
      <NewSessionPane
        workspaceId={selectedWorkspace.id}
        workspaceName={selectedWorkspace.displayName}
        engines={availableEngines}
        onCancel={() => setComposerOpen(false)}
        onLaunch={(engineId, count) => {
          handleLaunchMultiSeat({
            title: `Window ${layout.tabs.length + 1}`,
            engines: Array.from({ length: count }, () => engineId),
            task: '',
          });
          setComposerOpen(false);
        }}
      />
    );
  }

  const renderNotices = () => (
    <WorkspaceNotices
      operationError={operationError}
      persistenceWarning={persistenceWarning}
      failedSaveAttempts={failedSaveAttempts}
      onDismissError={() => setOperationError(null)}
      onRetrySave={() => void persistLayout(latestLayoutRef.current)}
    />
  );

  if (!activeTab) {
    return (
      <section
        ref={containerRef}
        aria-label={t('workspaceAria', { workspaceName: selectedWorkspace.displayName })}
        className="pane code-empty"
      >
        <header className="pane-titlebar workspace-empty__header">
          <span className="workspace-pill" title={selectedWorkspace.displayName}>
            <FolderIcon size={11} />
            {selectedWorkspace.displayName}
          </span>
          <span className="pane-titlebar__spacer" />
          <div className="code-pane-actions">
            <button
              ref={headerNewBtnRef}
              className="chrome-button"
              aria-haspopup="menu"
              aria-label={t('newPaneShort')}
              data-pane-menu-trigger="newPane"
              title={t('newPaneTitle')}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHeaderMenuOpen((open) => !open);
              }}
            >
              <PlusIcon size={14} />
            </button>
            {headerMenuOpen && (
              <CodePaneNewMenu
                anchorRect={headerNewBtnRef.current?.getBoundingClientRect()}
                workspaceName={selectedWorkspace.displayName}
                availableEngines={availableEngines}
                onLaunchTerminal={() => { setHeaderMenuOpen(false); handleLaunchTerminal(); }}
                onLaunchAgent={(wireId, displayName) => { setHeaderMenuOpen(false); handleLaunchAgent(wireId, displayName); }}
                onSplitDown={() => { setHeaderMenuOpen(false); handleLaunchTerminal(); }}
                onNewTab={() => { setHeaderMenuOpen(false); handleLaunchTerminal(); }}
                onNewSession={() => { setHeaderMenuOpen(false); setComposerOpen(true); }}
                onCloseMenu={() => setHeaderMenuOpen(false)}
              />
            )}
          </div>
        </header>
        {renderEmptyLauncher()}
        {renderNotices()}
      </section>
    );
  }

  return (
    <section
      ref={canvasRef}
      aria-label={t('workspacePaneCanvasAria', { workspaceName: selectedWorkspace.displayName })}
      className="workspace-pane-canvas"
      data-fullscreen={layout.fullscreenLeafId !== null || undefined}
    >
      {layout.fullscreenLeafId === null ? (
        <CodeWorkbenchTabBar
          workspaceName={selectedWorkspace.displayName}
          gitBranch={gitBranch}
          changedFilesCount={changedFilesCount}
          tabs={layout.tabs}
          activeTabId={activeTab.id}
          focusedLeafId={focusedLeafId}
          terminalStatus={terminalStatus}
          availableEngines={availableEngines}
          onSelectTab={handleSelectTab}
          onCloseTab={handleCloseTab}
          onSplit={handleWorkbenchSplit}
          onEqualize={handleEqualize}
          onLaunchTerminal={handleLaunchTerminal}
          onLaunchAgent={handleLaunchAgent}
          onNewSession={() => setComposerOpen(true)}
          onOpenDiffs={() =>
            openDiffsInRightDock({
              workspaceId: selectedWorkspace.id,
              workspaceName: selectedWorkspace.displayName,
            })
          }
          onOpenFiles={() => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('kite:open-right-dock-file'));
            }
          }}
        />
      ) : null}
      <div className="workspace-pane-canvas__stage">
        {layout.tabs.map((tab) => {
          const resolvedActiveId =
            layout.tabs.find((t) => t.id === layout.activeTabId)?.id ||
            layout.tabs[0]?.id ||
            null;
          const isActive = tab.id === resolvedActiveId;
          return (
            <div
              key={tab.id}
              className={`workspace-tab-layer${isActive ? ' workspace-tab-layer--active' : ''}`}
              aria-hidden={!isActive}
            >
              <div className="workspace-tab-layer__tree">{renderPaneNode(tab.root)}</div>
            </div>
          );
        })}
      </div>
      {allTerminalLeaves.map(({ leaf: l }) => {
        const occ = l.occupant as PaneOccupantTerminal;
        const slotEl = getOrCreateTerminalSlotHost(l.id);
        const resolvedActiveId =
          layout.tabs.find((t) => t.id === layout.activeTabId)?.id ||
          layout.tabs[0]?.id ||
          null;
        const isTabActive = activeTab ? activeTab.id === resolvedActiveId : true;
        const isLeafFocused = isTabActive && focusedLeafId === l.id;
        return createPortal(
          <TerminalView
            key={occ.sessionId}
            chrome="pane"
            workspaceId={selectedWorkspace.id}
            paneId={l.id}
            sessionId={occ.sessionId}
            initialEngine={occ.engine || occ.runtime?.engine}
            title={occ.label}
            isFocused={isLeafFocused}
            onStatusChange={(status) => {
              // Do not paint a green/working dot merely because the PTY process is alive.
              // Live agent working/needsInput/done status flows from terminalRegistry events.
              if (status === 'terminated') {
                setTerminalStatus((prev) =>
                  prev[occ.sessionId] === 'failed' ? prev : { ...prev, [occ.sessionId]: 'failed' },
                );
              } else if (status === 'exited') {
                setTerminalStatus((prev) =>
                  prev[occ.sessionId] === 'idle' || !(occ.sessionId in prev)
                    ? prev
                    : { ...prev, [occ.sessionId]: 'idle' },
                );
              }
            }}
          />,
          slotEl,
          occ.sessionId,
        );
      })}
      {activeDrag && (
        <PaneDragOverlay
          sourceLeafId={activeDrag.sourceLeafId}
          sourceTitle={activeDrag.sourceTitle}
          initialPointerX={activeDrag.startX}
          initialPointerY={activeDrag.startY}
          onDrop={handleDrop}
          onCancel={() => setActiveDrag(null)}
        />
      )}
      {renderNotices()}
      {resumeModalPane && (
        <AgentPaneResumeModal
          isOpen={true}
          workspaceId={selectedWorkspace.id}
          paneId={resumeModalPane.paneId}
          engine={resumeModalPane.engine}
          title={resumeModalPane.title}
          onClose={() => setResumeModalPane(null)}
          onResumeSelected={(key) => {
            handleApplyPaneSessionKey(resumeModalPane.paneId, key);
            setResumeModalPane(null);
          }}
          onStartFresh={() => {
            handleApplyPaneSessionKey(resumeModalPane.paneId, globalThis.crypto.randomUUID());
            setResumeModalPane(null);
          }}
        />
      )}
      {accountSwitcherProvider && (
        <AccountSwitcherModal
          provider={accountSwitcherProvider.id}
          providerLabel={accountSwitcherProvider.label}
          isOpen={true}
          onClose={() => setAccountSwitcherProvider(null)}
          onAccountSwitched={() => {
            if (typeof subscriptionQuotaManager?.fetchAll === 'function') {
              void subscriptionQuotaManager.fetchAll(true);
            }
          }}
        />
      )}
    </section>
  );
};

export const CodeWorkspace = React.memo(CodeWorkspaceInner);

export default CodeWorkspace;
