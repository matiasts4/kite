import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileCode2,
  GitCompareArrows,
  Globe,
  MessageSquare,
  Terminal,
  X,
} from 'lucide-react';
import { AgentStatusIndicator, resolveActivityVisualState } from '../ui/AgentStatusIndicator';
import { BrandLogo } from '../ui/BrandLogo';
import { Icon } from '../ui/Icon';
import { DEFAULT_SHELL_OPTIONS, detectUrlQuery } from './createMenuCatalog';
import type { ShellOption, WorkbenchLauncherKind } from './workbenchUiTypes';
import './workbench.css';
import '../views/chat/styles/chat-split.css';

export interface WorkbenchEmptyPaneThreadOption {
  id: string;
  title: string;
  provider?: string;
  workspaceName?: string;
  status?: string;
}

export interface WorkbenchEmptyPaneProps {
  onLaunch: (kind: WorkbenchLauncherKind, query?: string) => void;
  onOpenCreateMenu?: (initialQuery?: string) => void;
  onClosePane?: () => void;
  title?: string;
  subtitle?: string;
  className?: string;
  recentThreads?: ReadonlyArray<WorkbenchEmptyPaneThreadOption>;
  onSelectThread?: (threadId: string) => void;
  shells?: ReadonlyArray<ShellOption>;
  onLaunchTerminal?: (shell?: ShellOption) => void;
}

interface LauncherEntry {
  kind: WorkbenchLauncherKind;
  label: string;
  subtitle: string;
  icon: typeof MessageSquare;
  keywords: string[];
}

const DEFAULT_QUICK_SHELL_IDS = new Set(['powershell', 'cmd', 'bash']);
const RECENT_THREADS_PREVIEW_LIMIT = 6;

const LAUNCHER_ENTRIES: ReadonlyArray<LauncherEntry> = [
  {
    kind: 'thread',
    label: 'New Thread',
    subtitle: 'Start a fresh chat',
    icon: MessageSquare,
    keywords: ['thread', 'agent', 'chat', 'new', 'conversation'],
  },
  {
    kind: 'editor',
    label: 'Open File',
    subtitle: 'Inspect code or docs',
    icon: FileCode2,
    keywords: ['file', 'editor', 'code', 'markdown', 'open'],
  },
  {
    kind: 'diff',
    label: 'Git Diffs',
    subtitle: 'Review working changes',
    icon: GitCompareArrows,
    keywords: ['diff', 'git', 'review', 'changes', 'patch'],
  },
  {
    kind: 'browser',
    label: 'Browser',
    subtitle: 'Preview localhost or web',
    icon: Globe,
    keywords: ['browser', 'web', 'url', 'localhost', 'http'],
  },
  {
    kind: 'terminal',
    label: 'Terminal',
    subtitle: 'Run commands or scripts',
    icon: Terminal,
    keywords: ['terminal', 'shell', 'cli', 'console', 'prompt'],
  },
];

type NavigableItem =
  | { type: 'surface'; entry: LauncherEntry }
  | { type: 'thread'; thread: WorkbenchEmptyPaneThreadOption };

function formatShellPillLabel(shell: ShellOption): string {
  return shell.id === 'cmd' ? 'CMD' : shell.label;
}

function isLiveThreadStatus(status?: string): boolean {
  const state = resolveActivityVisualState(status);
  return state === 'running' || state === 'waiting' || state === 'backgroundWorking';
}

export const WorkbenchEmptyPane: React.FC<WorkbenchEmptyPaneProps> = ({
  onLaunch,
  onOpenCreateMenu,
  onClosePane,
  title = 'New pane',
  subtitle,
  className,
  recentThreads,
  onSelectThread,
  shells,
  onLaunchTerminal,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const cleanedQuery = useMemo(() => query.replace(/^\/+/, '').trim(), [query]);
  const normalizedQuery = cleanedQuery.toLowerCase();
  const detectedUrl = useMemo(() => detectUrlQuery(cleanedQuery), [cleanedQuery]);

  const quickShells = useMemo<ReadonlyArray<ShellOption>>(() => {
    if (shells && shells.length > 0) return shells.slice(0, 4);
    return DEFAULT_SHELL_OPTIONS.filter((shell) => DEFAULT_QUICK_SHELL_IDS.has(shell.id));
  }, [shells]);

  const filteredEntries = useMemo<ReadonlyArray<LauncherEntry>>(() => {
    if (!normalizedQuery) return LAUNCHER_ENTRIES;

    const matchingShell = quickShells.some(
      (shell) =>
        shell.label.toLowerCase().includes(normalizedQuery) ||
        shell.id.toLowerCase().includes(normalizedQuery),
    );

    const matches = LAUNCHER_ENTRIES.filter(
      (entry) =>
        entry.label.toLowerCase().includes(normalizedQuery) ||
        entry.subtitle.toLowerCase().includes(normalizedQuery) ||
        entry.kind.toLowerCase().includes(normalizedQuery) ||
        entry.keywords.some((kw) => kw.includes(normalizedQuery)) ||
        (entry.kind === 'terminal' && matchingShell),
    );

    if (detectedUrl) {
      const browserEntry = LAUNCHER_ENTRIES.find((entry) => entry.kind === 'browser');
      if (!browserEntry) return matches;
      return [browserEntry, ...matches.filter((entry) => entry.kind !== 'browser')];
    }

    return matches;
  }, [detectedUrl, normalizedQuery, quickShells]);

  const filteredThreads = useMemo<ReadonlyArray<WorkbenchEmptyPaneThreadOption>>(() => {
    if (!recentThreads || recentThreads.length === 0) return [];
    if (!normalizedQuery) return recentThreads;
    return recentThreads.filter(
      (thread) =>
        thread.title.toLowerCase().includes(normalizedQuery) ||
        (thread.provider ?? '').toLowerCase().includes(normalizedQuery) ||
        (thread.workspaceName ?? '').toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery, recentThreads]);

  const displayedThreads = useMemo<ReadonlyArray<WorkbenchEmptyPaneThreadOption>>(() => {
    if (normalizedQuery) return filteredThreads;
    return filteredThreads.slice(0, RECENT_THREADS_PREVIEW_LIMIT);
  }, [filteredThreads, normalizedQuery]);

  const hiddenThreadCount = normalizedQuery
    ? 0
    : Math.max(0, filteredThreads.length - displayedThreads.length);

  const navigableItems = useMemo<ReadonlyArray<NavigableItem>>(() => {
    const surfaceItems: NavigableItem[] = filteredEntries.map((entry) => ({
      type: 'surface',
      entry,
    }));
    const threadItems: NavigableItem[] = displayedThreads.map((thread) => ({
      type: 'thread',
      thread,
    }));
    return [...surfaceItems, ...threadItems];
  }, [displayedThreads, filteredEntries]);

  useEffect(() => {
    setActiveIndex(0);
  }, [normalizedQuery, navigableItems.length]);

  const launchSurface = (kind: WorkbenchLauncherKind) => {
    if (kind === 'browser' && detectedUrl) {
      onLaunch('browser', detectedUrl);
      return;
    }
    onLaunch(kind, cleanedQuery || undefined);
  };

  const launchShell = (shell: ShellOption) => {
    if (onLaunchTerminal) {
      onLaunchTerminal(shell);
      return;
    }
    onLaunch('terminal', shell.id);
  };

  const activateItem = (item: NavigableItem | undefined) => {
    if (!item) {
      if (onOpenCreateMenu) {
        onOpenCreateMenu(cleanedQuery);
      }
      return;
    }
    if (item.type === 'surface') {
      launchSurface(item.entry.kind);
      return;
    }
    onSelectThread?.(item.thread.id);
  };

  const handleContainerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key === '/' &&
      document.activeElement !== inputRef.current &&
      !(document.activeElement instanceof HTMLInputElement) &&
      !(document.activeElement instanceof HTMLTextAreaElement)
    ) {
      event.preventDefault();
      inputRef.current?.focus();
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (navigableItems.length > 0) {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % navigableItems.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      if (navigableItems.length > 0) {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + navigableItems.length) % navigableItems.length);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (detectedUrl) {
        const selected = navigableItems[activeIndex];
        if (selected && selected.type === 'thread') {
          onSelectThread?.(selected.thread.id);
        } else {
          onLaunch('browser', detectedUrl);
        }
        return;
      }
      activateItem(navigableItems[activeIndex] ?? navigableItems[0]);
      return;
    }
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      setQuery('');
    }
  };

  const rootClassName = className
    ? `workbench-empty-pane split-launcher ${className}`
    : 'workbench-empty-pane split-launcher';

  const hasRecentThreads = Boolean(recentThreads && recentThreads.length > 0);
  const surfaceOffset = filteredEntries.length;

  return (
    <div
      className={rootClassName}
      data-testid="workbench-empty-pane"
      tabIndex={-1}
      onKeyDown={handleContainerKeyDown}
    >
      <div className="split-launcher__card">
        <div className="split-launcher__header">
          <div className="split-launcher__heading">
            <h2 className="split-launcher__title">{title}</h2>
            {subtitle ? <p className="split-launcher__subtitle">{subtitle}</p> : null}
          </div>
          {onClosePane ? (
            <button
              type="button"
              className="split-launcher__close"
              data-testid="empty-pane-close"
              aria-label="Close pane"
              title="Close pane"
              onClick={onClosePane}
            >
              <X size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="split-launcher__search">
          <span className="split-launcher__slash" aria-hidden="true">
            /
          </span>
          <input
            ref={inputRef}
            type="text"
            className="split-launcher__input"
            data-testid="empty-pane-launcher-input"
            aria-label="Quick launcher"
            placeholder="Search threads, surfaces, or URL..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          {detectedUrl ? (
            <span className="split-launcher__url-pill" data-testid="empty-pane-url-badge">
              URL
            </span>
          ) : null}
        </div>

        {filteredEntries.length > 0 ? (
          <div className="split-launcher__section">
            <div className="split-launcher__section-label">Quick Launch</div>
            <div className="split-launcher__grid">
              {filteredEntries.map((entry, index) => {
                const isUrlHighlight = entry.kind === 'browser' && Boolean(detectedUrl);
                const isActive = activeIndex === index;

                if (entry.kind === 'terminal') {
                  return (
                    <div
                      key={entry.kind}
                      className={`split-launcher__surface-card split-launcher__surface-card--terminal${
                        isActive ? ' split-launcher__surface-card--active' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="split-launcher__surface-main"
                        data-testid={`empty-pane-launch-${entry.kind}`}
                        data-active={isActive ? 'true' : undefined}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => launchSurface(entry.kind)}
                      >
                        <span className="split-launcher__surface-icon">
                          <Icon icon={entry.icon} size="sm" />
                        </span>
                        <span className="split-launcher__surface-copy">
                          <span className="split-launcher__surface-title">{entry.label}</span>
                        </span>
                      </button>
                      {quickShells.length > 0 ? (
                        <div className="split-launcher__shell-pills" role="group" aria-label="Quick shells">
                          {quickShells.map((shell) => (
                            <button
                              key={shell.id}
                              type="button"
                              className="split-launcher__shell-pill"
                              data-testid={`empty-pane-shell-${shell.id}`}
                              title={shell.description}
                              onClick={(event) => {
                                event.stopPropagation();
                                launchShell(shell);
                              }}
                            >
                              {formatShellPillLabel(shell)}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                }

                return (
                  <button
                    key={entry.kind}
                    type="button"
                    className={`split-launcher__surface-card split-launcher__surface-btn${
                      isActive ? ' split-launcher__surface-card--active' : ''
                    }${isUrlHighlight ? ' split-launcher__surface-card--highlight' : ''}`}
                    data-testid={`empty-pane-launch-${entry.kind}`}
                    data-active={isActive ? 'true' : undefined}
                    data-url-detected={isUrlHighlight ? 'true' : undefined}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => launchSurface(entry.kind)}
                  >
                    <span className="split-launcher__surface-icon">
                      <Icon icon={entry.icon} size="sm" />
                    </span>
                    <span className="split-launcher__surface-copy">
                      <span className="split-launcher__surface-title">{entry.label}</span>
                      <span className="split-launcher__surface-sub">
                        {isUrlHighlight ? `Open ${detectedUrl}` : entry.subtitle}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {hasRecentThreads ? (
          <div className="split-launcher__section" data-testid="empty-pane-recent-threads">
            <div className="split-launcher__section-header">
              <span className="split-launcher__section-label">Recent Threads</span>
              <span className="split-launcher__section-count">
                {hiddenThreadCount > 0 ? `${displayedThreads.length} / ${filteredThreads.length}` : filteredThreads.length}
              </span>
            </div>
            {displayedThreads.length === 0 ? (
              <div className="split-launcher__empty">No matching threads found.</div>
            ) : (
              <div className="split-launcher__thread-list" role="listbox" aria-label="Recent threads">
                {displayedThreads.map((thread, threadIdx) => {
                  const navIdx = surfaceOffset + threadIdx;
                  const isActive = activeIndex === navIdx;
                  const isLive = isLiveThreadStatus(thread.status);
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`split-launcher__thread-row${
                        isActive ? ' split-launcher__thread-row--active' : ''
                      }`}
                      data-testid={`empty-pane-thread-${thread.id}`}
                      onMouseEnter={() => setActiveIndex(navIdx)}
                      onClick={() => onSelectThread?.(thread.id)}
                    >
                      <span className="split-launcher__thread-leading">
                        {isLive ? (
                          <AgentStatusIndicator status={thread.status} size={12} />
                        ) : (
                          <BrandLogo engine={thread.provider || 'antigravity'} size={14} />
                        )}
                      </span>
                      <span className="split-launcher__thread-title">{thread.title}</span>
                      {thread.workspaceName ? (
                        <span className="split-launcher__thread-ws">{thread.workspaceName}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {filteredEntries.length === 0 && filteredThreads.length === 0 ? (
          <div className="split-launcher__empty">
            No matching surfaces{hasRecentThreads ? ' or threads' : ''}.
          </div>
        ) : null}
      </div>
    </div>
  );
};
