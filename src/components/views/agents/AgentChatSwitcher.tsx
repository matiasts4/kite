import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Pencil, Pin, Plus, Search } from 'lucide-react';
import { ArchiveIcon, CalendarIcon, CheckIcon, CloseIcon } from '../chat/ChatIcons';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';

export interface AgentChatTab {
  id: string;
  title: string;
  status?: string;
  unread?: boolean;
  pinned?: boolean;
  running?: boolean;
  routineId?: string | null;
  placeCount?: number;
  updatedAtUnixMs?: number;
}

export interface AgentChatSwitcherProps {
  agentName: string;
  tabs: AgentChatTab[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void | Promise<string | null | void>;
  onRename: (id: string, title: string) => void;
  onArchive: (id: string) => void;
  onTogglePin?: (id: string, pinned: boolean) => void;
  onOpenArchived: () => void;
  getTabPrefetchHandlers?: (tabId: string) => {
    onPointerEnter?: () => void;
    onPointerLeave?: () => void;
    onPointerDown?: () => void;
  };
}

type TabStatusKind = 'running' | 'waiting' | 'failed' | null;

function resolveTabStatusKind(tab: Pick<AgentChatTab, 'running' | 'status'>): TabStatusKind {
  if (tab.running || tab.status === 'running') return 'running';
  if (tab.status === 'waiting' || tab.status === 'pendingApproval') return 'waiting';
  if (tab.status === 'error' || tab.status === 'failed') return 'failed';
  return null;
}

function formatSwitcherRelativeTime(timestamp?: number, locale?: AppLocale): string {
  if (!timestamp) return translate(agentShellHubMessages, 'timeNow', undefined, locale);
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return translate(agentShellHubMessages, 'timeNow', undefined, locale);
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return translate(agentShellHubMessages, 'timeMinutesAgo', { count: diffMin }, locale);
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return translate(agentShellHubMessages, 'timeHoursAgo', { count: diffHour }, locale);
  const diffDays = Math.floor(diffHour / 24);
  return translate(agentShellHubMessages, 'timeDaysAgo', { count: diffDays }, locale);
}

interface PopoverCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

interface AgentChatSwitcherPopoverProps {
  agentName: string;
  tabs: AgentChatTab[];
  manualTabs: AgentChatTab[];
  routineTabs: AgentChatTab[];
  activeTab: AgentChatTab | null;
  selectedId: string | null;
  triggerRef: React.RefObject<HTMLButtonElement>;
  onSelect: (id: string) => void;
  onNew: () => void | Promise<string | null | void>;
  onRename: (id: string, title: string) => void;
  onArchive: (id: string) => void;
  onTogglePin?: (id: string, pinned: boolean) => void;
  onOpenArchived: () => void;
  onClose: () => void;
  getTabPrefetchHandlers?: (tabId: string) => {
    onPointerEnter?: () => void;
    onPointerLeave?: () => void;
    onPointerDown?: () => void;
  };
}

const AgentChatSwitcherPopover: React.FC<AgentChatSwitcherPopoverProps> = ({
  agentName,
  tabs,
  manualTabs,
  routineTabs,
  activeTab,
  selectedId,
  triggerRef,
  onSelect,
  onNew,
  onRename,
  onArchive,
  onTogglePin,
  onOpenArchived,
  onClose,
  getTabPrefetchHandlers,
}) => {
  const { locale, t } = useMessages(agentShellHubMessages);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [routinesOpen, setRoutinesOpen] = useState<boolean>(() => Boolean(activeTab?.routineId));
  const [coords, setCoords] = useState<PopoverCoords>({
    top: 48,
    left: 12,
    width: 320,
    maxHeight: 400,
  });

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl || typeof window === 'undefined') return;
    const rect = triggerEl.getBoundingClientRect();
    const vw = window.innerWidth || 1366;
    const vh = window.innerHeight || 840;
    const margin = 12;
    const gap = 6;
    const width = Math.min(340, Math.max(240, vw - margin * 2));
    const left = Math.max(margin, Math.min(rect.left, vw - width - margin));
    const spaceBelow = Math.max(160, vh - rect.bottom - margin - gap);
    const maxHeight = Math.min(440, spaceBelow);
    const top = Math.max(margin, Math.min(rect.bottom + gap, vh - Math.min(260, maxHeight) - margin));
    setCoords({
      top: Math.round(top),
      left: Math.round(left),
      width: Math.round(width),
      maxHeight: Math.round(maxHeight),
    });
  }, [triggerRef]);

  useLayoutEffect(() => {
    updatePosition();
    const handleReposition = () => updatePosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [updatePosition]);

  useEffect(() => {
    const handlePointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (editingId) {
        ev.preventDefault();
        setEditingId(null);
        return;
      }
      ev.preventDefault();
      onClose();
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [editingId, onClose, triggerRef]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredManualTabs = useMemo(() => {
    if (!normalizedQuery) return manualTabs;
    return manualTabs.filter((tab) =>
      (tab.title || t('newChatTitle')).toLowerCase().includes(normalizedQuery),
    );
  }, [manualTabs, normalizedQuery, t]);

  const filteredRoutineTabs = useMemo(() => {
    if (!normalizedQuery) return routineTabs;
    return routineTabs.filter((tab) =>
      (tab.title || t('newChatTitle')).toLowerCase().includes(normalizedQuery),
    );
  }, [routineTabs, normalizedQuery, t]);

  const handleStartRename = (id: string, currentTitle: string) => {
    setEditingId(id);
    setEditingTitle(currentTitle);
  };

  const handleSaveRename = (e: React.FormEvent, id: string) => {
    e.preventDefault();
    const trimmed = editingTitle.trim();
    if (trimmed) {
      onRename(id, trimmed);
    }
    setEditingId(null);
  };

  const renderStatusDot = (tab: AgentChatTab, selected: boolean) => {
    const statusKind = resolveTabStatusKind(tab);
    if (statusKind === 'running') {
      return (
        <span className="agent-chat-switcher__status-slot" aria-hidden="true">
          <AgentStatusIndicator
            status="running"
            size={12}
            className="agent-chat-switcher__status-indicator"
          />
        </span>
      );
    }
    if (statusKind === 'waiting') {
      return (
        <span className="agent-chat-switcher__status-slot" aria-hidden="true">
          <AgentStatusIndicator
            status="waiting"
            size={12}
            showPing={false}
            className="agent-chat-switcher__status-indicator"
          />
        </span>
      );
    }
    if (statusKind === 'failed') {
      return (
        <span className="agent-chat-switcher__status-slot" aria-hidden="true">
          <AgentStatusIndicator
            status="failed"
            size={12}
            className="agent-chat-switcher__status-indicator"
          />
        </span>
      );
    }
    if (!selected && tab.unread) {
      return (
        <span className="agent-chat-switcher__status-slot" aria-hidden="true">
          <i
            aria-hidden="true"
            className="agent-chat-tab__dot-unread"
            data-testid={`agent-tab-unread-dot-${tab.id}`}
          />
        </span>
      );
    }
    return <span aria-hidden="true" className="agent-chat-switcher__dot-spacer" />;
  };

  const renderRowMetaClass = (tab: AgentChatTab) => {
    const statusKind = resolveTabStatusKind(tab);
    if (statusKind === 'running') return 'agent-chat-switcher__row-meta agent-chat-switcher__row-meta--running';
    if (statusKind === 'waiting') return 'agent-chat-switcher__row-meta agent-chat-switcher__row-meta--waiting';
    return 'agent-chat-switcher__row-meta';
  };

  const renderRowStatusText = (tab: AgentChatTab, selected: boolean) => {
    const statusKind = resolveTabStatusKind(tab);
    if (statusKind === 'running') return t('statusWorking');
    if (statusKind === 'waiting') return t('statusNeedsYou');
    if (statusKind === 'failed') return t('statusFailed');
    if (!selected && tab.unread) return t('statusNewReply');
    return formatSwitcherRelativeTime(tab.updatedAtUnixMs, locale);
  };

  const renderPinButton = (tab: AgentChatTab, title: string) => {
    if (!onTogglePin) return null;
    const isPinned = Boolean(tab.pinned);
    return (
      <button
        type="button"
        className="agent-chat-switcher__row-icon-btn agent-chat-switcher__row-pin-btn"
        aria-pressed={isPinned}
        data-pinned={isPinned ? 'true' : undefined}
        aria-label={
          isPinned
            ? t('unpinConversationAria', { title })
            : t('pinConversationAria', { title })
        }
        title={isPinned ? t('unpinConversationTitle') : t('pinConversationTitle')}
        onClick={(e) => {
          e.stopPropagation();
          onTogglePin(tab.id, !isPinned);
        }}
      >
        <Pin
          size={11}
          aria-hidden="true"
          fill={isPinned ? 'currentColor' : 'none'}
        />
      </button>
    );
  };

  const showSearch = tabs.length > 4;

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t('switcherAria', { name: agentName })}
      data-testid="agent-chat-switcher-popover"
      className="agent-chat-switcher__popover"
      style={{
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${coords.width}px`,
        maxHeight: `${coords.maxHeight}px`,
      }}
    >
      {showSearch ? (
        <div className="agent-chat-switcher__search">
          <Search size={13} aria-hidden="true" className="agent-chat-switcher__search-icon" />
          <input
            type="search"
            className="ui-field agent-chat-switcher__search-input"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder={t('switcherSearchPlaceholder')}
            aria-label={t('switcherSearchAria')}
          />
        </div>
      ) : null}

      <div className="agent-chat-switcher__scroll scroll-quiet">
        <div className="agent-chat-switcher__section">
          <div className="agent-chat-switcher__section-label">
            {t('switcherConversationsHeading')}
          </div>
          {filteredManualTabs.length === 0 ? (
            <p className="agent-chat-switcher__empty">
              {normalizedQuery ? t('switcherNoMatches') : t('noChatsYet', { name: agentName })}
            </p>
          ) : (
            <ul className="agent-chat-switcher__list">
              {filteredManualTabs.map((tab) => {
                const selected = tab.id === selectedId;
                const isEditing = editingId === tab.id;
                const isPinned = Boolean(tab.pinned);
                const title = tab.title || t('newChatTitle');
                return (
                  <li
                    key={tab.id}
                    className={`agent-chat-switcher__row${selected ? ' agent-chat-switcher__row--selected' : ''}${isPinned ? ' agent-chat-switcher__row--pinned' : ''}`}
                  >
                    {isEditing ? (
                      <form
                        className="agent-chat-switcher__rename-form"
                        onSubmit={(e) => handleSaveRename(e, tab.id)}
                      >
                        <label className="agent-chat-switcher__rename-label">
                          <span className="sr-only">{t('chatTitleLabel')}</span>
                          <input
                            autoFocus
                            className="ui-field agent-chat-switcher__rename-input"
                            maxLength={1024}
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.currentTarget.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.stopPropagation();
                                setEditingId(null);
                              }
                            }}
                          />
                        </label>
                        <button
                          type="submit"
                          aria-label={t('saveChatTitleAria')}
                          className="agent-chat-switcher__row-icon-btn"
                          disabled={!editingTitle.trim()}
                        >
                          <CheckIcon size={12} />
                        </button>
                        <button
                          type="button"
                          aria-label={t('cancelChatRenameAria')}
                          className="agent-chat-switcher__row-icon-btn"
                          onClick={() => setEditingId(null)}
                        >
                          <CloseIcon size={12} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="agent-chat-switcher__row-btn"
                          aria-current={selected ? 'page' : undefined}
                          {...(getTabPrefetchHandlers ? getTabPrefetchHandlers(tab.id) : {})}
                          onClick={() => {
                            onSelect(tab.id);
                            onClose();
                          }}
                          onDoubleClick={() => handleStartRename(tab.id, tab.title)}
                        >
                          {renderStatusDot(tab, selected)}
                          <span className="agent-chat-switcher__row-title">{title}</span>
                          <span className={renderRowMetaClass(tab)}>
                            {renderRowStatusText(tab, selected)}
                          </span>
                        </button>
                        <div className="agent-chat-switcher__row-actions">
                          {renderPinButton(tab, title)}
                          <button
                            type="button"
                            className="agent-chat-switcher__row-icon-btn"
                            aria-label={t('renameChatAria', { title })}
                            title={t('contextMenuRename')}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStartRename(tab.id, tab.title);
                            }}
                          >
                            <Pencil size={11} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="agent-chat-switcher__row-icon-btn"
                            aria-label={t('archiveTabTitle', { title })}
                            title={t('archiveTabTitle', { title })}
                            onClick={(e) => {
                              e.stopPropagation();
                              onArchive(tab.id);
                            }}
                          >
                            <ArchiveIcon size={11} />
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {routineTabs.length > 0 ? (
          <div className="agent-chat-switcher__section agent-chat-switcher__routines">
            <button
              type="button"
              className="agent-chat-switcher__routines-toggle"
              data-testid="agent-chat-switcher-routines-toggle"
              aria-expanded={routinesOpen}
              onClick={() => setRoutinesOpen((prev) => !prev)}
            >
              {routinesOpen ? (
                <ChevronDown size={12} aria-hidden="true" />
              ) : (
                <ChevronRight size={12} aria-hidden="true" />
              )}
              <span>{t('switcherRoutineRuns', { count: filteredRoutineTabs.length })}</span>
            </button>

            {routinesOpen ? (
              filteredRoutineTabs.length === 0 ? (
                <p className="agent-chat-switcher__empty">{t('switcherNoMatches')}</p>
              ) : (
                <ul className="agent-chat-switcher__list">
                  {filteredRoutineTabs.map((tab) => {
                    const selected = tab.id === selectedId;
                    const isPinned = Boolean(tab.pinned);
                    const title = tab.title || t('newChatTitle');
                    return (
                      <li
                        key={tab.id}
                        className={`agent-chat-switcher__row${selected ? ' agent-chat-switcher__row--selected' : ''}${isPinned ? ' agent-chat-switcher__row--pinned' : ''}`}
                      >
                        <button
                          type="button"
                          className="agent-chat-switcher__row-btn"
                          aria-current={selected ? 'page' : undefined}
                          {...(getTabPrefetchHandlers ? getTabPrefetchHandlers(tab.id) : {})}
                          onClick={() => {
                            onSelect(tab.id);
                            onClose();
                          }}
                        >
                          <span className="agent-chat-switcher__routine-glyph" aria-hidden="true">
                            <CalendarIcon size={11} strokeWidth={2} />
                          </span>
                          {renderStatusDot(tab, selected)}
                          <span className="agent-chat-switcher__row-title">{title}</span>
                          <span className={renderRowMetaClass(tab)}>
                            {renderRowStatusText(tab, selected)}
                          </span>
                        </button>
                        <div className="agent-chat-switcher__row-actions">
                          {renderPinButton(tab, title)}
                          <button
                            type="button"
                            className="agent-chat-switcher__row-icon-btn"
                            aria-label={t('archiveTabTitle', { title })}
                            title={t('archiveTabTitle', { title })}
                            onClick={(e) => {
                              e.stopPropagation();
                              onArchive(tab.id);
                            }}
                          >
                            <ArchiveIcon size={11} />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : null}
          </div>
        ) : null}
      </div>

      <footer className="agent-chat-switcher__footer">
        <button
          type="button"
          className="agent-chat-switcher__footer-btn"
          data-testid="agent-chat-switcher-new"
          onClick={() => {
            onNew();
            onClose();
          }}
        >
          <Plus size={12} aria-hidden="true" />
          <span>{t('switcherNewConversation')}</span>
        </button>
        <button
          type="button"
          className="agent-chat-switcher__footer-btn"
          data-testid="agent-chat-switcher-archived"
          onClick={() => {
            onOpenArchived();
            onClose();
          }}
        >
          <ArchiveIcon size={12} />
          <span>{t('archivedChatsTitle')}</span>
        </button>
      </footer>
    </div>,
    document.body,
  );
};

export const AgentChatSwitcher: React.FC<AgentChatSwitcherProps> = ({
  agentName,
  tabs,
  selectedId,
  onSelect,
  onNew,
  onRename,
  onArchive,
  onTogglePin,
  onOpenArchived,
  getTabPrefetchHandlers,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const manualTabs = useMemo(() => tabs.filter((tab) => !tab.routineId), [tabs]);
  const routineTabs = useMemo(() => tabs.filter((tab) => Boolean(tab.routineId)), [tabs]);
  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === selectedId) ?? null,
    [tabs, selectedId],
  );
  const activeStatusKind = activeTab ? resolveTabStatusKind(activeTab) : null;
  const activeTitle = activeTab?.title || t('newChatTitle');

  const hasOtherRunning = useMemo(
    () =>
      tabs.some(
        (tab) => tab.id !== selectedId && resolveTabStatusKind(tab) === 'running',
      ),
    [tabs, selectedId],
  );

  const hasUnreadManual = useMemo(
    () =>
      manualTabs.some(
        (tab) =>
          tab.id !== selectedId &&
          !resolveTabStatusKind(tab) &&
          Boolean(tab.unread),
      ),
    [manualTabs, selectedId],
  );

  return (
    <div className="agent-chat-switcher">
      <button
        ref={triggerRef}
        type="button"
        className={`agent-chat-switcher__trigger${open ? ' agent-chat-switcher__trigger--open' : ''}`}
        data-testid="agent-chat-switcher-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={activeTitle}
        onClick={() => setOpen((prev) => !prev)}
      >
        {activeStatusKind === 'running' ? (
          <AgentStatusIndicator
            status="running"
            size={12}
            className="agent-chat-switcher__status-indicator"
          />
        ) : activeStatusKind === 'waiting' ? (
          <AgentStatusIndicator
            status="waiting"
            size={12}
            showPing={false}
            className="agent-chat-switcher__status-indicator"
          />
        ) : activeStatusKind === 'failed' ? (
          <AgentStatusIndicator
            status="failed"
            size={12}
            className="agent-chat-switcher__status-indicator"
          />
        ) : hasOtherRunning ? (
          <span
            className="agent-chat-switcher__other-running"
            data-testid="agent-switcher-has-running"
            title={t('statusWorking')}
            aria-label={t('statusWorking')}
          >
            <AgentStatusIndicator status="running" size={11} />
          </span>
        ) : null}
        <span className="agent-chat-switcher__title">{activeTitle}</span>
        {hasUnreadManual ? (
          <i
            className="agent-chat-tab__dot-unread"
            data-testid="agent-switcher-has-unread"
            aria-label={t('switcherUnreadAria')}
          />
        ) : null}
        <ChevronDown size={13} aria-hidden="true" className="agent-chat-switcher__chevron" />
      </button>

      {open ? (
        <AgentChatSwitcherPopover
          agentName={agentName}
          tabs={tabs}
          manualTabs={manualTabs}
          routineTabs={routineTabs}
          activeTab={activeTab}
          selectedId={selectedId}
          triggerRef={triggerRef}
          onSelect={onSelect}
          onNew={onNew}
          onRename={onRename}
          onArchive={onArchive}
          onTogglePin={onTogglePin}
          onOpenArchived={onOpenArchived}
          onClose={() => setOpen(false)}
          getTabPrefetchHandlers={getTabPrefetchHandlers}
        />
      ) : null}
    </div>
  );
};

export default AgentChatSwitcher;
