import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Columns2, Plus, Search, X } from 'lucide-react';
import { BrandLogo } from '../../../ui/BrandLogo';
import { AgentStatusIndicator } from '../../../ui/AgentStatusIndicator';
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

  const workspaceNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      map.set(ws.id, ws.displayName || ws.name || ws.id);
    }
    return map;
  }, [workspaces]);

  const filteredThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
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
  }, [knownThreadsList, query, workspaceNameById]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [query, filteredThreads.length]);

  useEffect(() => {
    if (isFocused) {
      inputRef.current?.focus();
    }
  }, [isFocused]);

  const openSet = useMemo(() => new Set(openThreadIds), [openThreadIds]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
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
        <div className="thread-split-picker__card">
          <div className="thread-split-picker__heading">
            <h3 className="thread-split-picker__title">{t('splitPickerTitle')}</h3>
            <p className="thread-split-picker__subtitle">
              {t('splitPickerSubtitle')}
            </p>
          </div>

          <div className="thread-split-picker__controls">
            <div className="thread-split-picker__search">
              <Search size={13} aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                autoFocus
                aria-label={t('searchThreadsSplitAria')}
                placeholder={t('searchThreadsPlaceholder')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="thread-split-picker__new-btn"
              data-testid="thread-split-picker-new"
              onClick={(e) => {
                e.stopPropagation();
                onCreateNewThread();
              }}
            >
              <Plus size={13} aria-hidden="true" />
              <span>{t('newThread')}</span>
            </button>
          </div>

          <div className="thread-split-picker__list" role="listbox" aria-label={t('threadsAria')}>
            {filteredThreads.length === 0 ? (
              <div className="thread-split-picker__empty">
                {t('splitPickerEmpty')}
              </div>
            ) : (
              filteredThreads.map((thread, idx) => {
                const isOpen = openSet.has(thread.id);
                const isHighlighted = idx === highlightedIndex;
                const wsLabel = thread.workspaceId ? workspaceNameById.get(thread.workspaceId) : null;
                return (
                  <button
                    key={thread.id}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    className={`thread-split-picker__row${
                      isHighlighted ? ' thread-split-picker__row--highlighted' : ''
                    }`}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectThread(thread.id);
                    }}
                  >
                    {thread.status === 'running' ? (
                      <AgentStatusIndicator status="running" size={12} />
                    ) : (
                      <BrandLogo engine={thread.provider || 'antigravity'} size={14} />
                    )}
                    <span className="thread-split-picker__row-title">
                      {thread.title || t('chatThreadFallback')}
                    </span>
                    {wsLabel ? (
                      <span className="thread-split-picker__row-meta">{wsLabel}</span>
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
    </section>
  );
};
