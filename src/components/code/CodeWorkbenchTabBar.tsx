import React, { useEffect, useRef, useState } from 'react';
import {
  Columns2,
  FileDiff,
  FolderGit2,
  FolderTree,
  GitBranch,
  LayoutGrid,
  LayoutTemplate,
  Plus,
  Rows2,
  Terminal,
  X,
} from 'lucide-react';
import type { AgentEngineDescriptor, PaneAxis, WorkspaceTab } from './types';
import type { TerminalStatus } from './PaneNodeRenderer';
import { getAllLeaves } from './treeUtils';
import { cleanAgentTitle } from '../../lib/agentNames';
import { BrandLogo } from '../views/agents/engineMetadata';
import { useMessages } from '../../lib/i18n';
import { codeTerminalMessages } from '../../lib/i18n/messages/codeTerminal';
import { CodePaneNewMenu } from './CodePaneMenu';
import './code-workbench.css';

export interface CodeWorkbenchTabBarProps {
  workspaceName: string;
  gitBranch?: string | null;
  changedFilesCount?: number;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  focusedLeafId: string | null;
  terminalStatus?: Record<string, TerminalStatus>;
  availableEngines: AgentEngineDescriptor[];
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onSplit: (axis: PaneAxis, engine?: { id: string; name: string }) => void;
  onEqualize: () => void;
  onLaunchTerminal: () => void;
  onLaunchAgent: (engineId: string, engineName: string) => void;
  onNewSession: () => void;
  onOpenDiffs: () => void;
  onOpenFiles: () => void;
}

function formatWorkbenchTabTitle(
  rawTitle: string | undefined,
  index: number,
  formatWindowTitle: (num: string | number) => string
): string {
  const cleaned = cleanAgentTitle(rawTitle);
  const defaultWindowMatch = cleaned ? /^(?:Ventana|Window)\s+(\d+)$/i.exec(cleaned) : null;
  if (defaultWindowMatch) {
    return formatWindowTitle(defaultWindowMatch[1]);
  }
  if (
    !cleaned ||
    cleaned === 'Terminal' ||
    cleaned === 'Multi-seat Session' ||
    cleaned === 'Untitled'
  ) {
    return formatWindowTitle(index + 1);
  }
  return cleaned;
}

const STATUS_PRECEDENCE: Record<TerminalStatus, number> = {
  idle: 0,
  done: 1,
  working: 2,
  needsInput: 3,
  failed: 4,
};

function resolveTabStatus(
  tab: WorkspaceTab,
  terminalStatus?: Record<string, TerminalStatus>
): TerminalStatus {
  if (!terminalStatus) return 'idle';
  const leaves = getAllLeaves(tab.root);
  let best: TerminalStatus = 'idle';
  for (const leaf of leaves) {
    if (leaf.occupant.kind !== 'terminal') continue;
    const status = terminalStatus[leaf.occupant.sessionId] || 'idle';
    if (STATUS_PRECEDENCE[status] > STATUS_PRECEDENCE[best]) {
      best = status;
    }
  }
  return best;
}

function resolvePrimaryTabEngine(
  tab: WorkspaceTab,
  focusedLeafId: string | null
): string | null {
  const leaves = getAllLeaves(tab.root);
  const preferredLeafId = focusedLeafId || tab.focusedLeafId;
  const primary =
    leaves.find((l) => l.id === preferredLeafId) ||
    leaves.find((l) => l.id === tab.focusedLeafId) ||
    leaves[0] ||
    null;
  if (!primary || primary.occupant.kind !== 'terminal') return null;
  const rawEngine = (
    primary.occupant.engine ||
    primary.occupant.runtime?.engine ||
    ''
  ).trim();
  const normalized = rawEngine.toLowerCase();
  if (!normalized || normalized === 'powershell' || normalized === 'terminal') {
    return null;
  }
  return rawEngine;
}

export const CodeWorkbenchTabBar: React.FC<CodeWorkbenchTabBarProps> = ({
  workspaceName,
  gitBranch = null,
  changedFilesCount = 0,
  tabs,
  activeTabId,
  focusedLeafId,
  terminalStatus,
  availableEngines,
  onSelectTab,
  onCloseTab,
  onSplit,
  onEqualize,
  onLaunchTerminal,
  onLaunchAgent,
  onNewSession,
  onOpenDiffs,
  onOpenFiles,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!newMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest('.code-pane-menu') ||
        (newBtnRef.current && target && newBtnRef.current.contains(target))
      ) {
        return;
      }
      setNewMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNewMenuOpen(false);
      }
    };
    const timer = window.setTimeout(() => {
      window.addEventListener('pointerdown', handlePointerDown);
    }, 0);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [newMenuOpen]);

  const resolvedActiveId =
    tabs.find((t) => t.id === activeTabId)?.id || tabs[0]?.id || null;
  const activeTab = tabs.find((t) => t.id === resolvedActiveId) || null;
  const activePaneCount = activeTab ? getAllLeaves(activeTab.root).length : 0;

  return (
    <header
      className="code-workbench-tabbar"
      data-testid="code-workbench-tabbar"
      aria-label={t('workbenchAria', { workspaceName })}
    >
      <div className="code-workbench-tabbar__context">
        <span className="code-workbench-workspace" title={workspaceName}>
          <FolderGit2 size={13} aria-hidden="true" />
          <span className="code-workbench-workspace__name">{workspaceName}</span>
        </span>
        {gitBranch ? (
          <span
            className="code-workbench-branch"
            data-testid="workbench-git-branch"
            title={t('gitBranchTitle', { branch: gitBranch })}
          >
            <GitBranch size={11} aria-hidden="true" />
            <span>{gitBranch}</span>
          </span>
        ) : null}
        {changedFilesCount > 0 ? (
          <button
            type="button"
            className="code-workbench-dirty"
            data-testid="workbench-dirty-badge"
            aria-label={
              changedFilesCount === 1
                ? t('pendingChangesOneAria')
                : t('pendingChangesManyAria', { count: changedFilesCount })
            }
            title={t('pendingChangesTitle')}
            onClick={onOpenDiffs}
          >
            +{changedFilesCount}
          </button>
        ) : null}
      </div>

      <div className="code-workbench-tabbar__center">
        <div
          className="code-workbench-tabbar__tabs"
          role="tablist"
          aria-label={t('workbenchTabsAria')}
        >
          {tabs.map((tab, index) => {
            const isActive = tab.id === resolvedActiveId;
            const leafCount = getAllLeaves(tab.root).length;
            const title = formatWorkbenchTabTitle(tab.title, index, (num) =>
              t('windowTitle', { index: num })
            );
            const status = resolveTabStatus(tab, terminalStatus);
            const engine = resolvePrimaryTabEngine(
              tab,
              isActive ? focusedLeafId : null
            );

            return (
              <div
                key={tab.id}
                className={`code-workbench-tab${isActive ? ' code-workbench-tab--active' : ''}`}
                data-tab-id={tab.id}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="code-workbench-tab__select"
                  title={title}
                  onClick={() => onSelectTab(tab.id)}
                >
                  <span
                    className="code-workbench-tab__dot"
                    data-status={status}
                    aria-hidden="true"
                  />
                  <span className="code-workbench-tab__icon" aria-hidden="true">
                    {engine ? (
                      <BrandLogo engine={engine} size={12} />
                    ) : (
                      <Terminal size={12} />
                    )}
                  </span>
                  <span className="code-workbench-tab__title">{title}</span>
                  {leafCount > 1 ? (
                    <span
                      className="code-workbench-tab__count"
                      title={t('paneCountTitle', { count: leafCount })}
                    >
                      {leafCount}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="code-workbench-tab__close"
                  aria-label={t('closeNamedTab', { title })}
                  title={t('closeNamedTab', { title })}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        <button
          ref={newBtnRef}
          type="button"
          className="code-workbench-new-tab-btn"
          aria-haspopup="menu"
          aria-expanded={newMenuOpen}
          aria-label={t('newWorkbenchTabAria')}
          data-pane-menu-trigger="workbenchNewTab"
          title={t('newTabOrPaneTitle')}
          onClick={(e) => {
            e.stopPropagation();
            setNewMenuOpen((open) => !open);
          }}
        >
          <Plus size={13} aria-hidden="true" />
        </button>

        {newMenuOpen ? (
          <CodePaneNewMenu
            anchorRect={newBtnRef.current?.getBoundingClientRect()}
            workspaceName={workspaceName}
            availableEngines={availableEngines}
            onLaunchTerminal={onLaunchTerminal}
            onLaunchAgent={onLaunchAgent}
            onSplitDown={() => onSplit('horizontal')}
            onNewTab={onLaunchTerminal}
            onNewSession={onNewSession}
            onCloseMenu={() => setNewMenuOpen(false)}
          />
        ) : null}
      </div>

      <div className="code-workbench-tabbar__actions">
        <button
          type="button"
          className="code-workbench-action-btn"
          aria-label={t('splitRight')}
          title={t('splitRightTooltip')}
          onClick={() => onSplit('vertical')}
        >
          <Columns2 size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="code-workbench-action-btn"
          aria-label={t('splitDown')}
          title={t('splitDownTooltip')}
          onClick={() => onSplit('horizontal')}
        >
          <Rows2 size={13} aria-hidden="true" />
        </button>
        {activePaneCount > 1 ? (
          <button
            type="button"
            className="code-workbench-action-btn"
            aria-label={t('equalize')}
            title={t('equalizePanesTooltip')}
            onClick={onEqualize}
          >
            <LayoutTemplate size={13} aria-hidden="true" />
          </button>
        ) : null}

        <span className="code-workbench-tabbar__divider" aria-hidden="true" />

        <button
          type="button"
          className="code-workbench-action-btn"
          aria-label={t('diffsLabel')}
          title={t('openDiffsTitle')}
          onClick={onOpenDiffs}
        >
          <FileDiff size={13} aria-hidden="true" />
          <span className="code-workbench-action__label">{t('diffsLabel')}</span>
        </button>
        <button
          type="button"
          className="code-workbench-action-btn"
          aria-label={t('filesLabel')}
          title={t('openFilesTitle')}
          onClick={onOpenFiles}
        >
          <FolderTree size={13} aria-hidden="true" />
          <span className="code-workbench-action__label">{t('filesLabel')}</span>
        </button>
        <button
          type="button"
          className="code-workbench-action-btn code-workbench-action-btn--primary"
          aria-label={t('multiSeatLabel')}
          title={t('newMultiSeatSessionTitle')}
          onClick={onNewSession}
        >
          <LayoutGrid size={13} aria-hidden="true" />
          <span className="code-workbench-action__label">{t('multiSeatLabel')}</span>
        </button>
      </div>
    </header>
  );
};
