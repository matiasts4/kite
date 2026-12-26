import React, { useRef, useState, useEffect } from 'react';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ChevronDown,
  Columns2,
  LayoutGrid,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  Rows2,
  Server,
} from 'lucide-react';
import {
  FolderIcon,
  GitBranchIcon,
  PlusIcon,
  CloseIcon,
  CheckIcon,
  ChevronDownIcon,
  SearchIcon,
  PencilIcon,
  RefreshIcon,
} from '../ChatIcons';
import { isEphemeralDraftId } from '../ephemeralDraft';
import { BrandLogo } from '../../../ui/BrandLogo';
import { AgentStatusIndicator } from '../../../ui/AgentStatusIndicator';
import { resolveDockScopeKey, useDockScopeState } from '../../../dock/dockScopeStore';
import { useThreadViewAnchor } from '../../../../lib/workbench';
import { useEffectiveLayoutStructure } from '../../../../lib/templates/useSurfaceSlot';
import { getPlatform } from '../../../../lib/shortcuts/shortcutsRegistry';
import type { ExtendedChatThread } from '../types';
import type { UnregisteredWorkingDir } from '../../../../lib/workspacePathLabel';
import type { UseThreadBranchesResult } from './useThreadBranches';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';
import { useRemoteNodes } from '../../../../hooks/useRemoteNodes';
import { useWindowDragHandlers } from '../../../chrome/useWindowDragHandlers';
import { PortThreadPopover } from './PortThreadPopover';
import '../styles/chat-remote-header.css';

function useIsWorkbenchTopChrome(headerRef: React.RefObject<HTMLElement | null>): boolean {
  const [active, setActive] = useState<boolean>(() => {
    if (typeof document === 'undefined') return false;
    return document.querySelector('.app-frame')?.getAttribute('data-workbench-top-chrome') === 'true';
  });

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const appFrame = headerRef.current?.closest('.app-frame') ?? document.querySelector('.app-frame');
    if (!appFrame) {
      setActive(false);
      return;
    }
    const sync = () => setActive(appFrame.getAttribute('data-workbench-top-chrome') === 'true');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(appFrame, { attributes: true, attributeFilter: ['data-workbench-top-chrome'] });
    return () => observer.disconnect();
  }, [headerRef]);

  return active;
}

export interface SingleThreadHeaderProps {
  thread: ExtendedChatThread;
  effectiveWorkspaceName: string | null;
  unregisteredWorkingDir?: UnregisteredWorkingDir | null;
  workspaces?: Array<{ id: string; displayName?: string; name?: string }>;
  currentWorkspaceId?: string | null;
  onSelectWorkspace: (workspaceId: string | null) => void;
  onAddFolderAsProject?: (folderPath: string) => void | Promise<void>;
  branchState: UseThreadBranchesResult;
  editingTitleId: string | null;
  titleInput: string;
  onStartRename: (id: string, title: string) => void;
  onSaveRename: () => void;
  onChangeTitleInput: (val: string) => void;
  onCancelRename: () => void;
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingTitle?: boolean;
  titleRecentlyUpdated?: boolean;
  providerMeta: { engineId?: string; label: string; [key: string]: any };
  currentModelName: string;
  usageCard?: React.ReactNode;
  running: boolean;
  onNewThread?: () => void | Promise<string | null | undefined | void>;
  rightDockVisible?: boolean;
  dockPosition?: 'right' | 'bottom';
  onToggleRightDock?: () => void;
  showRightDockToggle?: boolean;
  isTopLeftPane?: boolean;
  isMulti: boolean;
  canSplit?: boolean;
  isMaximized?: boolean;
  onSplit?: (axis: 'vertical' | 'horizontal') => void;
  onSwapPane?: () => void;
  onEqualizePanes?: () => void;
  onToggleMaximize?: () => void;
  onClosePane: () => void;
  onPullBackRemoteThread?: () => Promise<void> | void;
  pullingBackRemoteThread?: boolean;
  onReconnectRemoteHost?: () => Promise<void> | void;
}

export const SingleThreadHeader: React.FC<SingleThreadHeaderProps> = React.memo(({
  thread,
  effectiveWorkspaceName,
  unregisteredWorkingDir = null,
  workspaces,
  currentWorkspaceId,
  onSelectWorkspace,
  onAddFolderAsProject,
  branchState,
  editingTitleId,
  titleInput,
  onStartRename,
  onSaveRename,
  onChangeTitleInput,
  onCancelRename,
  onRegenerateTitle,
  regeneratingTitle = false,
  titleRecentlyUpdated = false,
  providerMeta,
  currentModelName,
  usageCard,
  running,
  onNewThread: _onNewThread,
  rightDockVisible,
  dockPosition,
  onToggleRightDock,
  showRightDockToggle = true,
  isTopLeftPane = true,
  isMulti,
  canSplit = true,
  isMaximized = false,
  onSplit,
  onSwapPane,
  onEqualizePanes,
  onToggleMaximize,
  onClosePane,
  onPullBackRemoteThread,
  pullingBackRemoteThread = false,
  onReconnectRemoteHost,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const dragHandlers = useWindowDragHandlers();
  const { nodes: remoteNodes } = useRemoteNodes();
  const [wsDropdownOpen, setWsDropdownOpen] = useState(false);
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const wsDropdownRef = useRef<HTMLDivElement>(null);
  const splitMenuRef = useRef<HTMLDivElement>(null);
  const isWorkbenchSubBar = useIsWorkbenchTopChrome(headerRef);

  const {
    isRepo,
    gitBranch,
    branchesLoading,
    branchSearch,
    setBranchSearch,
    branchDropdownOpen,
    setBranchDropdownOpen,
    isCreatingBranch,
    setIsCreatingBranch,
    newBranchInput,
    setNewBranchInput,
    branchError,
    setBranchError,
    branchDropdownRef,
    filteredBranches,
    loadBranches,
    handleSwitchBranch,
    handleCreateBranch,
  } = branchState;

  useEffect(() => {
    if (!wsDropdownOpen) return;
    const handleGlobalClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wsDropdownRef.current && !wsDropdownRef.current.contains(target)) {
        setWsDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', handleGlobalClick);
    return () => window.removeEventListener('mousedown', handleGlobalClick);
  }, [wsDropdownOpen]);

  useEffect(() => {
    if (!splitMenuOpen) return;
    const handleGlobalClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (splitMenuRef.current && !splitMenuRef.current.contains(target)) {
        setSplitMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSplitMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleGlobalClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleGlobalClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [splitMenuOpen]);

  const canDragTitle = isMulti && editingTitleId !== thread.id;
  const layoutStructure = useEffectiveLayoutStructure();
  const resolvedDockPosition = dockPosition ?? layoutStructure.dockPosition;
  const dockViewAnchor = useThreadViewAnchor(thread.id);
  const dockScopeState = useDockScopeState(resolveDockScopeKey('chat', dockViewAnchor));
  const isBottomOnlyDockLayout =
    resolvedDockPosition === 'bottom' &&
    (layoutStructure.bottomDrawer.visibility !== 'closed' || dockScopeState.bottomDrawerTabs.length > 0);
  const resolvedDockVisible =
    rightDockVisible ??
    (isBottomOnlyDockLayout
      ? dockScopeState.bottomDrawerVisibility === 'open'
      : dockScopeState.visible);
  const DockToggleIcon = resolvedDockPosition === 'bottom' ? PanelBottom : PanelRight;
  const platform = getPlatform();

  return (
    <header
      ref={headerRef}
      className="chat-thread-header"
      role="toolbar"
      aria-label={t('threadHeaderAria')}
      data-top-right-chrome={showRightDockToggle && !isWorkbenchSubBar ? 'true' : undefined}
      data-top-left-chrome={isTopLeftPane && !isWorkbenchSubBar ? 'true' : undefined}
      data-workbench-subbar={isWorkbenchSubBar ? 'true' : undefined}
      data-tauri-drag-region={isWorkbenchSubBar ? undefined : 'deep'}
      onMouseDown={isWorkbenchSubBar ? undefined : dragHandlers.onMouseDown}
      onDoubleClick={isWorkbenchSubBar ? undefined : dragHandlers.onDoubleClick}
    >
      <div
        className="chat-thread-header__place"
      >
        {/* Workspace / Project selector */}
        <div className="chat-thread-header__menu-wrap chat-thread-header__ws-wrap" ref={wsDropdownRef}>
          <button
            type="button"
            className={`chat-thread-header__ws-btn${wsDropdownOpen ? ' chat-thread-header__ws-btn--active' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              setWsDropdownOpen((v) => !v);
              setBranchDropdownOpen(false);
              setSplitMenuOpen(false);
            }}
            title={
              effectiveWorkspaceName
                ? t('activeProjectTitle', { name: effectiveWorkspaceName })
                : unregisteredWorkingDir
                  ? t('unregisteredFolderTitle', { path: unregisteredWorkingDir.path })
                  : t('selectProjectFolderTitle')
            }
          >
            <FolderIcon size={13} style={{ color: 'var(--text-secondary)' }} />
            <strong>{effectiveWorkspaceName ?? unregisteredWorkingDir?.name ?? t('noFolder')}</strong>
            <ChevronDownIcon size={10} className={`chat-thread-header__chevron${wsDropdownOpen ? ' chat-thread-header__chevron--open' : ''}`} />
          </button>

          {wsDropdownOpen && (
            <div className="chat-thread-header__menu" data-no-drag data-tauri-drag-region="false" onClick={(e) => e.stopPropagation()}>
              <div className="chat-thread-header__menu-header">{t('selectProjectHeader')}</div>
              <div className="chat-thread-header__menu-list">
                {(() => {
                  const selectedWsId = thread.workspaceId ?? (currentWorkspaceId ?? null);
                  return (
                    <>
                      {!selectedWsId && unregisteredWorkingDir && onAddFolderAsProject && (
                        <button
                          type="button"
                          className="chat-thread-header__menu-item"
                          title={unregisteredWorkingDir.path}
                          onClick={() => {
                            setWsDropdownOpen(false);
                            void onAddFolderAsProject(unregisteredWorkingDir.path);
                          }}
                        >
                          <PlusIcon size={13} />
                          <span className="chat-thread-header__menu-item-text">
                            {t('addFolderAsProject', { name: unregisteredWorkingDir.name })}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        className={`chat-thread-header__menu-item${!selectedWsId ? ' chat-thread-header__menu-item--selected' : ''}`}
                        onClick={() => {
                          onSelectWorkspace(null);
                          setWsDropdownOpen(false);
                        }}
                      >
                        <FolderIcon size={13} />
                        <span className="chat-thread-header__menu-item-text">{t('noFolder')}</span>
                        {!selectedWsId && <CheckIcon size={12} className="chat-thread-header__menu-item-check" />}
                      </button>
                      {workspaces && workspaces.length > 0 ? (
                        workspaces.map((ws) => {
                          const isSelected = ws.id === selectedWsId;
                          return (
                            <button
                              key={ws.id}
                              type="button"
                              className={`chat-thread-header__menu-item${isSelected ? ' chat-thread-header__menu-item--selected' : ''}`}
                              onClick={() => {
                                onSelectWorkspace(ws.id);
                                setWsDropdownOpen(false);
                              }}
                            >
                              <FolderIcon size={13} />
                              <span className="chat-thread-header__menu-item-text">{ws.displayName || ws.name || ws.id}</span>
                              {isSelected && <CheckIcon size={12} className="chat-thread-header__menu-item-check" />}
                            </button>
                          );
                        })
                      ) : (
                        <div className="chat-thread-header__menu-empty">{t('noProjectsFound')}</div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          )}
        </div>

        {/* Git Branch Selector & Creator */}
        {(isRepo || gitBranch) && (
          <div className="chat-thread-header__menu-wrap" ref={branchDropdownRef}>
            <button
              type="button"
              className={`chat-thread-header__branch-btn${branchDropdownOpen ? ' chat-thread-header__branch-btn--active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                const next = !branchDropdownOpen;
                setBranchDropdownOpen(next);
                setWsDropdownOpen(false);
                setSplitMenuOpen(false);
                if (next) {
                  setBranchSearch('');
                  setIsCreatingBranch(false);
                  setNewBranchInput('');
                  void loadBranches();
                }
              }}
              title={t('gitBranchTitle', { branch: gitBranch || t('detachedBranch') })}
            >
              <GitBranchIcon size={11} />
              <span>{gitBranch || t('branchFallback')}</span>
              <ChevronDownIcon size={10} className={`chat-thread-header__chevron${branchDropdownOpen ? ' chat-thread-header__chevron--open' : ''}`} />
            </button>

            {branchDropdownOpen && (
              <div className="chat-thread-header__menu chat-thread-header__menu--branch" data-no-drag data-tauri-drag-region="false" onClick={(e) => e.stopPropagation()}>
                <div className="chat-thread-header__menu-header">
                  <span>{t('gitBranchesHeader')}</span>
                  {!isCreatingBranch && (
                    <button
                      type="button"
                      className="chat-thread-header__menu-action-btn"
                      onClick={() => {
                        setIsCreatingBranch(true);
                        setBranchError(null);
                      }}
                      title={t('createNewBranchTitle')}
                    >
                      <PlusIcon size={10} />
                      <span>{t('newShort')}</span>
                    </button>
                  )}
                </div>

                {branchError && (
                  <div className="chat-thread-header__menu-error">
                    {branchError}
                  </div>
                )}

                {isCreatingBranch ? (
                  <div className="chat-thread-header__create-branch-box">
                    <input
                      type="text"
                      placeholder={t('branchNamePlaceholder')}
                      value={newBranchInput}
                      autoFocus
                      onChange={(e) => setNewBranchInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleCreateBranch();
                        if (e.key === 'Escape') setIsCreatingBranch(false);
                      }}
                    />
                    <div className="chat-thread-header__create-branch-actions">
                      <button
                        type="button"
                        className="primary-button"
                        onClick={() => void handleCreateBranch()}
                        disabled={!newBranchInput.trim()}
                      >
                        {t('create')}
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setIsCreatingBranch(false)}
                      >
                        {t('cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="chat-thread-header__menu-search">
                      <SearchIcon size={12} />
                      <input
                        type="text"
                        placeholder={t('filterBranchesPlaceholder')}
                        value={branchSearch}
                        autoFocus
                        onChange={(e) => setBranchSearch(e.target.value)}
                      />
                    </div>

                    <div className="chat-thread-header__menu-list">
                      {branchesLoading ? (
                        <div className="chat-thread-header__menu-loading">{t('loadingBranches')}</div>
                      ) : filteredBranches.length > 0 ? (
                        filteredBranches.map((b) => {
                          const isCurrent = b === gitBranch;
                          return (
                            <button
                              key={b}
                              type="button"
                              className={`chat-thread-header__menu-item${isCurrent ? ' chat-thread-header__menu-item--selected' : ''}`}
                              onClick={() => void handleSwitchBranch(b)}
                            >
                              <GitBranchIcon size={12} />
                              <span className="chat-thread-header__menu-item-text">{b}</span>
                              {isCurrent && <CheckIcon size={12} className="chat-thread-header__menu-item-check" />}
                            </button>
                          );
                        })
                      ) : (
                        <div className="chat-thread-header__menu-empty">
                          {branchSearch.trim() ? (
                            <button
                              type="button"
                              className="chat-thread-header__create-from-search-btn"
                              onClick={() => {
                                setNewBranchInput(branchSearch.trim());
                                setIsCreatingBranch(true);
                              }}
                            >
                              {t('createNamedBranch', { name: branchSearch.trim() })}
                            </button>
                          ) : (
                            t('noBranchesFound')
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* Chat Title with inline rename (draggable in multi-pane mode to reorder) */}
        {editingTitleId === thread.id ? (
          <div
            className="chat-rail-rename chat-rail-rename--row"
            data-no-drag
            data-tauri-drag-region="false"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              type="text"
              value={titleInput}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => onChangeTitleInput(e.target.value)}
              onBlur={onSaveRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onSaveRename();
                if (e.key === 'Escape') onCancelRename();
              }}
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onSaveRename}
              title={t('saveTitle')}
            >
              <CheckIcon size={12} />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onCancelRename}
              title={t('cancel')}
            >
              <CloseIcon size={12} />
            </button>
          </div>
        ) : isWorkbenchSubBar ? (
          <button
            type="button"
            className="chat-thread-header__regen-btn"
            data-testid="thread-subbar-rename-btn"
            aria-label={t('renameChatTitle')}
            title={t('renameChatTitle')}
            onClick={(e) => {
              e.stopPropagation();
              onStartRename(thread.id, thread.title);
            }}
          >
            <PencilIcon size={11} />
          </button>
        ) : (
          <div
            className={`chat-thread-header__title-wrap${
              canDragTitle ? ' chat-thread-header__title-wrap--draggable' : ''
            }`}
            data-no-drag
            data-tauri-drag-region="false"
            draggable={canDragTitle}
            onDragStart={(e) => {
              if (!canDragTitle) return;
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('application/x-kite-thread', thread.id);
              e.dataTransfer.setData('text/plain', thread.id);
            }}
            onClick={() => onStartRename(thread.id, thread.title)}
            title={canDragTitle ? t('renameOrReorderChatTitle') : t('renameChatTitle')}
          >
            <span
              className={`chat-thread-header__title-text${
                titleRecentlyUpdated ? ' chat-thread-header__title-text--updated' : ''
              }`}
            >
              {thread.title || t('chatThreadFallback')}
            </span>
            <PencilIcon size={11} className="chat-thread-header__title-icon" />
          </div>
        )}
        {editingTitleId !== thread.id && !isEphemeralDraftId(thread.id) && onRegenerateTitle && (
          <button
            type="button"
            className="chat-thread-header__regen-btn"
            aria-label={t('regenerateTitle')}
            title={
              thread.titleOrigin === 'user'
                ? t('regenerateTitlePinned')
                : t('regenerateTitle')
            }
            disabled={regeneratingTitle}
            onClick={(e) => {
              e.stopPropagation();
              if (regeneratingTitle) return;
              onRegenerateTitle(thread.id);
            }}
          >
            <RefreshIcon size={12} className={regeneratingTitle ? 'animate-spin' : undefined} />
          </button>
        )}
      </div>

      {/* Trailing controls */}
      <div className="chat-thread-header__trailing" data-no-drag data-tauri-drag-region="false">
        {/* Informative model badge */}
        <span className="chat-thread-header__model">
          <BrandLogo
            engine={providerMeta.engineId || thread.provider}
            label={providerMeta.label}
            size={13}
          />
          <span>{currentModelName.replace(/^Claude /u, '')}</span>
        </span>

        {usageCard}

        {/* Status indicator (single counter lives at the bottom of the transcript) */}
        <span
          className={`chat-thread-header__status chat-thread-header__status--${
            running
              ? 'running'
              : thread.status === 'waiting'
              ? 'waiting'
              : thread.status === 'error'
              ? 'error'
              : 'idle'
          }`}
          role="status"
        >
          {running ? <AgentStatusIndicator status="running" size={12} /> : <i />}
        </span>

        {/* Remote Host & Sync Pill + Pull Back (for threads running on a paired Remote Node) */}
        {thread.remoteHost ? (
          <>
            <button
              type="button"
              className="chat-thread-header__remote-pill"
              data-testid="thread-header-remote-host-pill"
              data-sync-state={thread.remoteHost.syncState}
              data-clickable={
                thread.remoteHost.syncState === 'offline' && onReconnectRemoteHost
                  ? 'true'
                  : undefined
              }
              title={
                [
                  thread.remoteHost.nodeName,
                  thread.remoteHost.hostOs,
                  thread.remoteHost.branch,
                  thread.remoteHost.syncState === 'offline'
                    ? thread.remoteHost.pendingOutboxCount
                      ? `Offline (${thread.remoteHost.pendingOutboxCount} queued)`
                      : 'Offline — click to reconnect'
                    : thread.remoteHost.syncState === 'syncing'
                      ? 'Syncing'
                      : 'Synced',
                ]
                  .filter(Boolean)
                  .join(' · ')
              }
              onClick={() => {
                if (thread.remoteHost?.syncState === 'offline' && onReconnectRemoteHost) {
                  void onReconnectRemoteHost();
                }
              }}
            >
              <span
                className="chat-thread-header__remote-dot"
                data-state={thread.remoteHost.syncState}
                aria-hidden="true"
              />
              <Server size={11} aria-hidden="true" />
              <span className="chat-thread-header__remote-pill-label">
                {thread.remoteHost.branch
                  ? `${thread.remoteHost.nodeName} · ${thread.remoteHost.branch}`
                  : thread.remoteHost.nodeName}
              </span>
            </button>
            {onPullBackRemoteThread ? (
              <button
                type="button"
                className="chrome-button chat-thread-header__pullback-btn"
                data-testid="thread-header-pull-back-btn"
                disabled={pullingBackRemoteThread}
                title="Pull thread and changes back to Local"
                onClick={() => void onPullBackRemoteThread()}
              >
                <ArrowDownToLine size={12} aria-hidden="true" />
                <span>{pullingBackRemoteThread ? 'Pulling…' : 'Pull Back'}</span>
              </button>
            ) : null}
          </>
        ) : null}

        {/* Port Thread to Remote Node (local threads only) */}
        {!thread.remoteHost && remoteNodes.length > 0 && thread.id.trim().length > 0 && (
          <PortThreadPopover
            threadId={thread.id}
            nodes={remoteNodes}
            onBeforeOpen={() => {
              setWsDropdownOpen(false);
              setBranchDropdownOpen(false);
              setSplitMenuOpen(false);
            }}
          />
        )}

        {/* Split Controls (omitted inside unified Center Workbench where tab strip owns splitting) */}
        {!isWorkbenchSubBar && onSplit && (
          <div className="chat-thread-header__split-group" ref={splitMenuRef}>
            <button
              type="button"
              className="chrome-button chat-thread-header__split-btn"
              aria-label={t('splitRight')}
              title={canSplit ? t('splitRightShortcutTitle') : t('maxSplitPanesReached')}
              data-testid="thread-split-right-btn"
              disabled={!canSplit}
              onClick={(e) => {
                e.stopPropagation();
                setSplitMenuOpen(false);
                onSplit('vertical');
              }}
            >
              <Columns2 size={13} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={`chrome-button chat-thread-header__split-btn${
                splitMenuOpen ? ' chat-thread-header__split-btn--active' : ''
              }`}
              aria-label={t('splitLayoutOptions')}
              title={t('splitLayoutOptions')}
              aria-expanded={splitMenuOpen}
              aria-haspopup="menu"
              data-testid="thread-split-menu-btn"
              onClick={(e) => {
                e.stopPropagation();
                setWsDropdownOpen(false);
                setBranchDropdownOpen(false);
                setSplitMenuOpen((prev) => !prev);
              }}
            >
              <ChevronDown size={11} aria-hidden="true" />
            </button>

            {splitMenuOpen && (
              <div
                className="chat-thread-header__menu chat-thread-header__menu--right"
                role="menu"
                aria-label={t('splitLayoutMenuAria')}
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="chat-thread-header__menu-item"
                  disabled={!canSplit}
                  onClick={() => {
                    setSplitMenuOpen(false);
                    onSplit('vertical');
                  }}
                >
                  <Columns2 size={13} aria-hidden="true" />
                  <span className="chat-thread-header__menu-item-text">{t('splitRight')}</span>
                  <span className="chat-thread-header__menu-shortcut">Ctrl+\</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="chat-thread-header__menu-item"
                  disabled={!canSplit}
                  onClick={() => {
                    setSplitMenuOpen(false);
                    onSplit('horizontal');
                  }}
                >
                  <Rows2 size={13} aria-hidden="true" />
                  <span className="chat-thread-header__menu-item-text">{t('splitDown')}</span>
                  <span className="chat-thread-header__menu-shortcut">Ctrl+Shift+\</span>
                </button>

                {isMulti && (
                  <>
                    <div className="chat-thread-header__menu-divider" role="separator" />
                    {onSwapPane && (
                      <button
                        type="button"
                        role="menuitem"
                        className="chat-thread-header__menu-item"
                        onClick={() => {
                          setSplitMenuOpen(false);
                          onSwapPane();
                        }}
                      >
                        <ArrowLeftRight size={13} aria-hidden="true" />
                        <span className="chat-thread-header__menu-item-text">{t('swapPanes')}</span>
                      </button>
                    )}
                    {onEqualizePanes && (
                      <button
                        type="button"
                        role="menuitem"
                        className="chat-thread-header__menu-item"
                        onClick={() => {
                          setSplitMenuOpen(false);
                          onEqualizePanes();
                        }}
                      >
                        <LayoutGrid size={13} aria-hidden="true" />
                        <span className="chat-thread-header__menu-item-text">{t('equalizePanes')}</span>
                      </button>
                    )}
                    {onToggleMaximize && (
                      <button
                        type="button"
                        role="menuitem"
                        className="chat-thread-header__menu-item"
                        onClick={() => {
                          setSplitMenuOpen(false);
                          onToggleMaximize();
                        }}
                      >
                        {isMaximized ? (
                          <Minimize2 size={13} aria-hidden="true" />
                        ) : (
                          <Maximize2 size={13} aria-hidden="true" />
                        )}
                        <span className="chat-thread-header__menu-item-text">
                          {isMaximized ? t('restorePane') : t('maximizePane')}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="chat-thread-header__menu-item chat-thread-header__menu-item--danger"
                      onClick={() => {
                        setSplitMenuOpen(false);
                        onClosePane();
                      }}
                    >
                      <CloseIcon size={13} />
                      <span className="chat-thread-header__menu-item-text">{t('closePane')}</span>
                      <span className="chat-thread-header__menu-shortcut">Ctrl+W</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* RightDock / Side Panel Toggle (only on rightmost top split pane; omitted under workbench tab strip) */}
        {showRightDockToggle && !isWorkbenchSubBar && (
          <button
            type="button"
            className={`chrome-button${resolvedDockVisible ? ' chrome-button--selected' : ''}`}
            data-testid="side-panel-toggle"
            data-dock-position={resolvedDockPosition}
            aria-label={resolvedDockPosition === 'bottom' ? t('bottomPanel') : t('sidePanel')}
            aria-pressed={resolvedDockVisible}
            aria-keyshortcuts={platform === 'macos' ? 'Meta+Shift+B' : 'Control+Shift+B'}
            title={`${resolvedDockPosition === 'bottom' ? t('bottomPanel') : t('sidePanel')} (${platform === 'macos' ? 'Cmd+Shift+B' : 'Ctrl+Shift+B'})`}
            onClick={() => {
              if (onToggleRightDock) {
                onToggleRightDock();
              } else {
                window.dispatchEvent(
                  new CustomEvent('kite:toggle-right-dock', { detail: { threadId: thread.id } })
                );
              }
            }}
          >
            <DockToggleIcon size={14} strokeWidth={1.75} />
          </button>
        )}

        {/* Maximize / Restore pane in multi-pane view (omitted under Center Workbench tab strip) */}
        {!isWorkbenchSubBar && isMulti && onToggleMaximize && (
          <button
            type="button"
            className="chrome-button"
            aria-label={isMaximized ? t('restorePane') : t('maximizePane')}
            title={isMaximized ? t('restorePane') : t('maximizePane')}
            data-testid="thread-pane-maximize-btn"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMaximize();
            }}
          >
            {isMaximized ? (
              <Minimize2 size={13} aria-hidden="true" />
            ) : (
              <Maximize2 size={13} aria-hidden="true" />
            )}
          </button>
        )}

        {/* Close pane if in multi-pane view (omitted under Center Workbench tab strip) */}
        {!isWorkbenchSubBar && isMulti && (
          <button
            type="button"
            className="chrome-button chat-thread-header__close"
            aria-label={t('removeThreadFromViewAria')}
            title={t('removeFromViewTitle')}
            data-testid="thread-pane-close-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClosePane();
            }}
          >
            <CloseIcon size={13} />
          </button>
        )}
      </div>
    </header>
  );
});
