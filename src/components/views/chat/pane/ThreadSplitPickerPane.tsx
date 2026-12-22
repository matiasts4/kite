import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Columns2,
  FileCode2,
  GitCompareArrows,
  Globe,
  Plus,
  Terminal,
  X,
} from 'lucide-react';
import { AgentStatusIndicator, resolveActivityVisualState } from '../../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../../ui/BrandLogo';
import { detectUrlQuery } from '../../../workbench/createMenuCatalog';
import type { ExtendedChatThread } from '../types';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface ThreadSplitPickerPaneProps {
  leafId: string;
  knownThreadsList: ExtendedChatThread[];
  openThreadIds: string[];
  workspaces?: Array<{ id: string; displayName?: string; name?: string }>;
  isFocused: boolean;
  onFocus: () => void;
  onSelectThread: (threadId: string) => void;
  onCreateNewThread: () => void;
  onClose: () => void;
}

const WORKBENCH_SPLIT_EVENTS = {
  terminal: 'kite:workbench:open-terminal',
  file: 'kite:workbench:open-file',
  diff: 'kite:workbench:open-diff',
  browser: 'kite:workbench:open-browser',
} as const;

function dispatchWorkbenchSplitEvent(
  eventName: string,
  detail: Record<string, unknown>,
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(eventName, { detail, cancelable: true }));
}

function isLiveThreadStatus(status?: string): boolean {
  const state = resolveActivityVisualState(status);
  return state === 'running' || state === 'waiting' || state === 'backgroundWorking';
}

export const ThreadSplitPickerPane: React.FC<ThreadSplitPickerPaneProps> = ({
  knownThreadsList,
  openThreadIds,
  workspaces = [],
  isFocused,
  onFocus,
  onSelectThread,
  onCreateNewThread,
  onClose,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const cleanedQuery = useMemo(() => query.replace(/^\/+/, '').trim(), [query]);
  const detectedUrl = useMemo(() => detectUrlQuery(cleanedQuery), [cleanedQuery]);

  const workspaceNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      map.set(ws.id, ws.displayName || ws.name || ws.id);
    }
    return map;
  }, [workspaces]);

  const filteredThreads = useMemo(() => {
    const q = cleanedQuery.toLowerCase();
    return knownThreadsList.filter((thread) => {
      const meta = thread as ExtendedChatThread & { sideChat?: boolean; archived?: boolean };
      if (meta.sideChat || meta.archived) return false;
      if (!q) return true;
      const wsName = thread.workspaceId ? workspaceNameById.get(thread.workspaceId) ?? '' : '';
      return (
        (thread.title || '').toLowerCase().includes(q) ||
        (thread.provider || '').toLowerCase().includes(q) ||
        (thread.model || '').toLowerCase().includes(q) ||
        wsName.toLowerCase().includes(q)
      );
    });
  }, [cleanedQuery, knownThreadsList, workspaceNameById]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [cleanedQuery, filteredThreads.length]);

  useEffect(() => {
    if (isFocused) {
      inputRef.current?.focus();
    }
  }, [isFocused]);

  const openSet = useMemo(() => new Set(openThreadIds), [openThreadIds]);

  const openSurfaceInSplit = (kind: keyof typeof WORKBENCH_SPLIT_EVENTS) => {
    const detail: Record<string, unknown> = { split: 'horizontal' };
    if (kind === 'browser' && detectedUrl) {
      detail.url = detectedUrl;
    }
    dispatchWorkbenchSplitEvent(WORKBENCH_SPLIT_EVENTS[kind], detail);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (
      e.key === '/' &&
      document.activeElement !== inputRef.current &&
      !(document.activeElement instanceof HTMLInputElement) &&
      !(document.activeElement instanceof HTMLTextAreaElement)
    ) {
      e.preventDefault();
      inputRef.current?.focus();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredThreads.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % filteredThreads.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredThreads.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + filteredThreads.length) % filteredThreads.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      if (detectedUrl && filteredThreads.length === 0) {
        e.preventDefault();
        openSurfaceInSplit('browser');
        return;
      }
      const chosen = filteredThreads[highlightedIndex];
      if (chosen) {
        e.preventDefault();
        onSelectThread(chosen.id);
      }
    }
  };

  return (
    <section
      className="thread-split-picker"
      data-testid="thread-split-picker"
      aria-label={t('splitThreadPickerAria')}
      onClick={onFocus}
      onKeyDown={handleKeyDown}
    >
      <header className="chat-thread-header" role="toolbar" aria-label={t('splitPaneHeaderAria')}>
        <div className="chat-thread-header__place">
          <Columns2 size={13} aria-hidden="true" />
          <strong>{t('openInSplit')}</strong>
        </div>
        <div className="chat-thread-header__trailing">
          <button
            type="button"
            className="chrome-button chat-thread-header__close"
            aria-label={t('closeSplitPaneAria')}
            title={t('closePaneShortcutTitle')}
            data-testid="thread-split-picker-close"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="thread-split-picker__body">
        <div className="thread-split-picker__card split-launcher__card">
          <div className="split-launcher__heading">
            <h3 className="split-launcher__title">{t('splitPickerTitle')}</h3>
            <p className="split-launcher__subtitle">{t('splitPickerSubtitle')}</p>
          </div>

          <div className="split-launcher__search">
            <span className="split-launcher__slash" aria-hidden="true">
              /
            </span>
            <input
              ref={inputRef}
              type="text"
              autoFocus
              className="split-launcher__input"
              aria-label={t('searchThreadsSplitAria')}
              placeholder={t('searchThreadsPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {detectedUrl ? (
              <span className="split-launcher__url-pill">URL</span>
            ) : null}
          </div>

          <div className="split-launcher__section">
            <div className="split-launcher__section-label">Open Surface in Split</div>
            <div className="thread-split-picker__surface-strip" role="group" aria-label="Open surface in split">
              <button
                type="button"
                className="thread-split-picker__surface-btn thread-split-picker__surface-btn--primary"
                data-testid="thread-split-picker-new"
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateNewThread();
                }}
              >
                <span className="thread-split-picker__surface-icon">
                  <Plus size={14} aria-hidden="true" />
                </span>
                <span className="thread-split-picker__surface-label">{t('newThread')}</span>
              </button>

              <button
                type="button"
                className="thread-split-picker__surface-btn"
                data-testid="thread-split-picker-terminal"
                onClick={(e) => {
                  e.stopPropagation();
                  openSurfaceInSplit('terminal');
                }}
              >
                <span className="thread-split-picker__surface-icon">
                  <Terminal size={14} aria-hidden="true" />
                </span>
                <span className="thread-split-picker__surface-label">Terminal</span>
              </button>

              <button
                type="button"
                className="thread-split-picker__surface-btn"
                data-testid="thread-split-picker-file"
                onClick={(e) => {
                  e.stopPropagation();
                  openSurfaceInSplit('file');
                }}
              >
                <span className="thread-split-picker__surface-icon">
                  <FileCode2 size={14} aria-hidden="true" />
                </span>
                <span className="thread-split-picker__surface-label">File</span>
              </button>

              <button
                type="button"
                className="thread-split-picker__surface-btn"
                data-testid="thread-split-picker-diff"
                onClick={(e) => {
                  e.stopPropagation();
                  openSurfaceInSplit('diff');
                }}
              >
                <span className="thread-split-picker__surface-icon">
                  <GitCompareArrows size={14} aria-hidden="true" />
                </span>
                <span className="thread-split-picker__surface-label">Diffs</span>
              </button>

              <button
                type="button"
                className={`thread-split-picker__surface-btn${
                  detectedUrl ? ' thread-split-picker__surface-btn--highlight' : ''
                }`}
                data-testid="thread-split-picker-browser"
                data-url-detected={detectedUrl ? 'true' : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  openSurfaceInSplit('browser');
                }}
              >
                <span className="thread-split-picker__surface-icon">
                  <Globe size={14} aria-hidden="true" />
                </span>
                <span className="thread-split-picker__surface-label">Browser</span>
              </button>
            </div>
          </div>

          <div className="split-launcher__section">
            <div className="split-launcher__section-header">
              <span className="split-launcher__section-label">Recent Threads</span>
              <span className="split-launcher__section-count">{filteredThreads.length}</span>
            </div>
            <div className="split-launcher__thread-list" role="listbox" aria-label={t('threadsAria')}>
              {filteredThreads.length === 0 ? (
                <div className="split-launcher__empty">
                  {t('splitPickerEmpty')}
                </div>
              ) : (
                filteredThreads.map((thread, idx) => {
                  const isOpen = openSet.has(thread.id);
                  const isHighlighted = idx === highlightedIndex;
                  const wsLabel = thread.workspaceId ? workspaceNameById.get(thread.workspaceId) : null;
                  const isLive = isLiveThreadStatus(thread.status);
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      className={`split-launcher__thread-row thread-split-picker__row${
                        isHighlighted ? ' split-launcher__thread-row--active thread-split-picker__row--highlighted' : ''
                      }`}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectThread(thread.id);
                      }}
                    >
                      <span className="split-launcher__thread-leading">
                        {isLive ? (
                          <AgentStatusIndicator status={thread.status} size={12} />
                        ) : (
                          <BrandLogo engine={thread.provider || 'antigravity'} size={14} />
                        )}
                      </span>
                      <span className="split-launcher__thread-title">
                        {thread.title || t('chatThreadFallback')}
                      </span>
                      {wsLabel ? (
                        <span className="split-launcher__thread-ws">{wsLabel}</span>
                      ) : null}
                      {isOpen ? (
                        <span className="thread-split-picker__badge">{t('openBadge')}</span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
