import React from 'react';
import { Check, Clock, FolderPlus, ListFilter } from 'lucide-react';
import type { ThreadStatusFilter } from '../SidebarQuickNav';
import { ArchiveIcon, CloseIcon, PlusIcon, SearchIcon } from '../sidebarIcons';
import { THREAD_STATUS_FILTERS, type SidebarMessageKey } from './threadRosterHelpers';

export interface ThreadRosterToolbarProps {
  includeStatusFilter: boolean;
  searchQuery: string;
  searchShortcut: string;
  runningThreadsCount: number;
  liveBadgeLabel: string;
  effectiveStatusFilter: ThreadStatusFilter;
  filterMenuOpen: boolean;
  filterMenuRef: React.RefObject<HTMLDivElement>;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  onSearchChange: (value: string) => void;
  onToggleFilterMenu: () => void;
  onSelectStatusFilter: (next: ThreadStatusFilter) => void;
  onAddWorkspace?: () => void;
  onNewChat?: () => void;
}

export const ThreadRosterToolbar: React.FC<ThreadRosterToolbarProps> = ({
  includeStatusFilter,
  searchQuery,
  searchShortcut,
  runningThreadsCount,
  liveBadgeLabel,
  effectiveStatusFilter,
  filterMenuOpen,
  filterMenuRef,
  t,
  onSearchChange,
  onToggleFilterMenu,
  onSelectStatusFilter,
  onAddWorkspace,
  onNewChat,
}) => (
  <div className="chat-rail__toolbar" data-testid="thread-sidebar-toolbar">
    <div className="chat-rail__search">
      <span aria-hidden="true" className="chat-rail__search-icon">
        <SearchIcon size={13} />
      </span>
      <input
        type="text"
        aria-label={t('searchThreads')}
        title={t('searchThreadsTitle')}
        className="chat-rail__search-input"
        value={searchQuery}
        onChange={(event) => onSearchChange(event.currentTarget.value)}
        placeholder={
          includeStatusFilter ? t('searchThreadsPlaceholder') : t('searchInboxPlaceholder')
        }
      />
      {searchQuery ? (
        <button
          type="button"
          className="chat-rail__search-clear"
          aria-label={t('clearSearchAria')}
          onClick={() => onSearchChange('')}
        >
          <CloseIcon size={11} />
        </button>
      ) : (
        <kbd aria-hidden="true" className="chat-rail__search-kbd">
          {searchShortcut}
        </kbd>
      )}
    </div>

    {runningThreadsCount > 0 ? (
      <span
        className="chat-rail__live-badge"
        data-testid="thread-sidebar-live-count"
        title={t('runningCountLabel', { count: runningThreadsCount })}
        aria-label={t('runningCountLabel', { count: runningThreadsCount })}
      >
        <span aria-hidden="true" className="chat-rail__live-dot" />
        <span>{liveBadgeLabel}</span>
      </span>
    ) : null}

    <div className="chat-rail__toolbar-actions">
      {includeStatusFilter ? (
        <div className="chat-rail__filter-wrap" ref={filterMenuRef}>
          <button
            type="button"
            className={`chat-rail__toolbar-btn${
              effectiveStatusFilter !== 'all' ? ' chat-rail__toolbar-btn--active' : ''
            }`}
            aria-label={t('filterThreads')}
            title={t('filterThreads')}
            aria-expanded={filterMenuOpen}
            aria-haspopup="menu"
            data-active={effectiveStatusFilter !== 'all' ? 'true' : undefined}
            onClick={onToggleFilterMenu}
          >
            <ListFilter size={14} aria-hidden="true" />
          </button>
          {filterMenuOpen && (
            <div
              className="chat-rail__filter-menu"
              role="menu"
              aria-label={t('threadStatusFilterAria')}
            >
              {THREAD_STATUS_FILTERS.map((option) => {
                const selected = effectiveStatusFilter === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    className={`chat-rail__filter-option${
                      selected ? ' chat-rail__filter-option--selected' : ''
                    }`}
                    onClick={() => onSelectStatusFilter(option.id)}
                  >
                    <span>{t(option.labelKey)}</span>
                    {selected ? <Check size={12} aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {onAddWorkspace ? (
        <button
          type="button"
          className="chat-rail__toolbar-btn"
          aria-label={t('addProject')}
          title={t('addProject')}
          onClick={onAddWorkspace}
        >
          <FolderPlus size={14} aria-hidden="true" />
        </button>
      ) : null}

      {onNewChat ? (
        <button
          type="button"
          className="chat-rail__toolbar-btn sidebar__add"
          aria-label={t('newThread')}
          title={t('newThread')}
          onClick={onNewChat}
        >
          <PlusIcon size={14} />
        </button>
      ) : null}
    </div>
  </div>
);

export interface ThreadRosterBottomDockProps {
  onOpenRoutines?: () => void;
  routinesOpen: boolean;
  onOpenArchivedChats?: () => void;
  archivedCount?: number;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
}

export const ThreadRosterBottomDock: React.FC<ThreadRosterBottomDockProps> = ({
  onOpenRoutines,
  routinesOpen,
  onOpenArchivedChats,
  archivedCount,
  t,
}) => (
  <>
    {onOpenRoutines ? (
      <button
        type="button"
        aria-label={t('routines')}
        aria-pressed={routinesOpen}
        className={`chat-rail__more sidebar__routines-button${
          routinesOpen ? ' sidebar__routines-button--active' : ''
        }`}
        onClick={onOpenRoutines}
      >
        <Clock size={13} aria-hidden="true" />
        <span>{t('routines')}</span>
      </button>
    ) : null}

    <button
      type="button"
      aria-label={
        typeof archivedCount === 'number' && archivedCount > 0
          ? t('archivedThreadsWithCountAria', { count: archivedCount })
          : t('archivedThreads')
      }
      className="chat-rail__more"
      onClick={onOpenArchivedChats}
    >
      <ArchiveIcon size={13} />
      <span>{t('archivedThreads')}</span>
      {typeof archivedCount === 'number' && archivedCount > 0 && (
        <span className="chat-rail__badge" aria-hidden="true">
          {archivedCount}
        </span>
      )}
    </button>
  </>
);
