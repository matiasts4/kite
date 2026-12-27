import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Command,
  FileCode2,
  GitCompareArrows,
  Globe,
  MessageSquare,
  Search,
  Smartphone,
  Terminal,
  Waypoints,
} from 'lucide-react';
import { Icon } from '../ui/Icon';
import {
  DEFAULT_CREATE_MENU_ACTIONS,
  DEFAULT_QUICK_COMMANDS,
  DEFAULT_SHELL_OPTIONS,
  filterCreateMenuEntries,
} from './createMenuCatalog';
import type {
  CreateMenuAction,
  CreateMenuCategory,
  CreateMenuThreadOption,
  ShellOption,
  WorkbenchTabKind,
  WorkbenchTabView,
} from './workbenchUiTypes';
import './workbench.css';

export interface WorkbenchCreateMenuProps {
  open: boolean;
  onClose: () => void;
  onSelectAction: (action: CreateMenuAction) => void;
  onSelectShell?: (shell: ShellOption) => void;
  onOpenUrl?: (url: string) => void;
  onFocusTab?: (tabId: string) => void;
  onSelectThread?: (threadId: string) => void;
  onOpenFile?: (path: string) => void;
  openTabs?: ReadonlyArray<WorkbenchTabView>;
  recentThreads?: ReadonlyArray<CreateMenuThreadOption>;
  recentFiles?: ReadonlyArray<string>;
  shells?: ReadonlyArray<ShellOption>;
  actions?: ReadonlyArray<CreateMenuAction>;
  quickCommands?: ReadonlyArray<CreateMenuAction>;
  initialQuery?: string;
  initialSubmenu?: 'shell' | null;
  anchorLabel?: string;
  className?: string;
}

const SECTION_LABELS: Record<CreateMenuCategory, string> = {
  url: 'Open URL',
  create: 'Create',
  shell: 'Shells',
  'open-tab': 'Open Tabs',
  thread: 'Add Conversation',
  file: 'Files',
  command: 'Quick Commands',
};

function iconForKind(kind?: WorkbenchTabKind, category?: CreateMenuCategory) {
  if (category === 'command') return Command;
  if (category === 'url' || kind === 'browser') return Globe;
  if (kind === 'mobile') return Smartphone;
  if (category === 'shell' || kind === 'terminal') return Terminal;
  if (kind === 'thread') return MessageSquare;
  if (kind === 'diff') return GitCompareArrows;
  if (kind === 'subagent') return Waypoints;
  if (kind === 'editor' || category === 'file') return FileCode2;
  return Command;
}

export const WorkbenchCreateMenu: React.FC<WorkbenchCreateMenuProps> = ({
  open,
  onClose,
  onSelectAction,
  onSelectShell,
  onOpenUrl,
  onFocusTab,
  onSelectThread,
  onOpenFile,
  openTabs = [],
  recentThreads = [],
  recentFiles = [],
  shells = DEFAULT_SHELL_OPTIONS,
  actions = DEFAULT_CREATE_MENU_ACTIONS,
  quickCommands = DEFAULT_QUICK_COMMANDS,
  initialQuery = '',
  initialSubmenu = null,
  anchorLabel = 'New workbench tab or command',
  className,
}) => {
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [submenu, setSubmenu] = useState<'shell' | null>(initialSubmenu);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setSubmenu(initialSubmenu);
    setActiveIndex(0);
    inputRef.current?.focus();
  }, [open, initialQuery, initialSubmenu]);

  const entries = useMemo<CreateMenuAction[]>(() => {
    if (submenu === 'shell') {
      const shellEntries: CreateMenuAction[] = shells.map((shell) => ({
        id: `shell:${shell.id}`,
        category: 'shell',
        label: shell.label,
        description: shell.description,
        kind: 'terminal',
        shell: shell.id,
        keywords: [shell.id, shell.command ?? ''],
      }));
      const trimmed = query.trim().toLowerCase();
      if (!trimmed) return shellEntries;
      return shellEntries.filter(
        (item) =>
          item.label.toLowerCase().includes(trimmed) ||
          (item.description ?? '').toLowerCase().includes(trimmed) ||
          (item.shell ?? '').toLowerCase().includes(trimmed),
      );
    }

    return filterCreateMenuEntries({
      query,
      actions,
      shells,
      quickCommands,
      openTabs,
      recentThreads,
      recentFiles,
    });
  }, [submenu, shells, query, actions, quickCommands, openTabs, recentThreads, recentFiles]);

  useEffect(() => {
    setActiveIndex((prev) => {
      if (entries.length === 0) return 0;
      return Math.min(prev, entries.length - 1);
    });
  }, [entries.length]);

  if (!open) {
    return null;
  }

  const executeEntry = (entry: CreateMenuAction) => {
    if (submenu !== 'shell' && entry.hasSubmenu && entry.kind === 'terminal') {
      setSubmenu('shell');
      setQuery('');
      setActiveIndex(0);
      inputRef.current?.focus();
      return;
    }

    if (entry.category === 'url' && entry.url) {
      if (onOpenUrl) {
        onOpenUrl(entry.url);
      } else {
        onSelectAction(entry);
      }
      onClose();
      return;
    }

    if (entry.category === 'open-tab' && entry.tabId) {
      if (onFocusTab) {
        onFocusTab(entry.tabId);
      } else {
        onSelectAction(entry);
      }
      onClose();
      return;
    }

    if (entry.category === 'thread' && entry.threadId) {
      if (onSelectThread) {
        onSelectThread(entry.threadId);
      } else {
        onSelectAction(entry);
      }
      onClose();
      return;
    }

    if (entry.category === 'file' && entry.path) {
      if (onOpenFile) {
        onOpenFile(entry.path);
      } else {
        onSelectAction(entry);
      }
      onClose();
      return;
    }

    if (entry.category === 'shell' && entry.shell) {
      const matchedShell = shells.find((s) => s.id === entry.shell);
      if (matchedShell && onSelectShell) {
        onSelectShell(matchedShell);
      } else {
        onSelectAction(entry);
      }
      onClose();
      return;
    }

    onSelectAction(entry);
    onClose();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (entries.length > 0) {
        setActiveIndex((prev) => (prev + 1) % entries.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (entries.length > 0) {
        setActiveIndex((prev) => (prev - 1 + entries.length) % entries.length);
      }
      return;
    }
    if (event.key === 'ArrowRight') {
      const active = entries[activeIndex];
      if (submenu !== 'shell' && active?.hasSubmenu && active.kind === 'terminal') {
        event.preventDefault();
        setSubmenu('shell');
        setQuery('');
        setActiveIndex(0);
      }
      return;
    }
    if (event.key === 'ArrowLeft' && submenu === 'shell') {
      event.preventDefault();
      setSubmenu(null);
      setQuery('');
      setActiveIndex(0);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const active = entries[activeIndex];
      if (active) {
        executeEntry(active);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (submenu === 'shell') {
        setSubmenu(null);
        setQuery('');
        setActiveIndex(0);
      } else {
        onClose();
      }
    }
  };

  const activeEntry = entries[activeIndex];
  const rootClassName = className
    ? `workbench-create-menu ${className}`
    : 'workbench-create-menu';

  const renderedRows: React.ReactNode[] = [];
  let lastCategory: CreateMenuCategory | null = null;
  entries.forEach((entry, index) => {
    if (entry.category !== lastCategory) {
      lastCategory = entry.category;
      renderedRows.push(
        <div
          key={`section-${entry.category}-${index}`}
          className="workbench-create-menu__section-label"
          role="presentation"
        >
          {SECTION_LABELS[entry.category]}
        </div>,
      );
    }

    const isSelected = index === activeIndex;
    const EntryIcon = iconForKind(entry.kind, entry.category);
    const itemClasses = [
      'workbench-create-menu__item',
      isSelected ? 'workbench-create-menu__item--active' : '',
      entry.category === 'url' ? 'workbench-create-menu__item--url' : '',
    ]
      .filter(Boolean)
      .join(' ');

    renderedRows.push(
      <button
        key={entry.id}
        id={`${listboxId}-opt-${index}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        className={itemClasses}
        data-testid={`create-menu-item-${entry.id}`}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => executeEntry(entry)}
      >
        <span className="workbench-create-menu__item-icon" aria-hidden="true">
          <Icon icon={EntryIcon} size="sm" />
        </span>
        <span className="workbench-create-menu__item-body">
          <span className="workbench-create-menu__item-label">{entry.label}</span>
          {entry.description ? (
            <span className="workbench-create-menu__item-desc">
              {entry.description}
            </span>
          ) : null}
        </span>
        {entry.shortcut ? (
          <span className="workbench-create-menu__shortcut">{entry.shortcut}</span>
        ) : null}
        {submenu !== 'shell' && entry.hasSubmenu ? (
          <span className="workbench-create-menu__item-icon" aria-hidden="true">
            <Icon icon={ChevronRight} size="xs" />
          </span>
        ) : null}
      </button>,
    );
  });

  return (
    <div
      className={rootClassName}
      role="dialog"
      aria-label={anchorLabel}
      data-testid="workbench-create-menu"
      data-submenu={submenu ?? 'root'}
      onKeyDown={handleKeyDown}
    >
      <div className="workbench-create-menu__header">
        {submenu === 'shell' ? (
          <button
            type="button"
            className="workbench-icon-button"
            aria-label="Back to create menu"
            data-testid="create-menu-back"
            onClick={() => {
              setSubmenu(null);
              setQuery('');
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
          >
            <Icon icon={ChevronLeft} size="sm" />
          </button>
        ) : null}

        <div className="workbench-create-menu__search-wrap">
          <span className="workbench-create-menu__item-icon" aria-hidden="true">
            <Icon icon={Search} size="sm" />
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              activeEntry ? `${listboxId}-opt-${activeIndex}` : undefined
            }
            aria-label={
              submenu === 'shell' ? 'Filter shell profiles' : 'Search tabs, files, URLs, or commands'
            }
            className="workbench-create-menu__input"
            data-testid="create-menu-input"
            placeholder={
              submenu === 'shell'
                ? 'Choose a shell (PowerShell, WSL, bash, zsh)...'
                : 'Search conversations, tabs, files, or paste a URL...'
            }
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
          />
        </div>
      </div>

      <div
        id={listboxId}
        className="workbench-create-menu__list"
        role="listbox"
        aria-label={submenu === 'shell' ? 'Available shells' : 'Create menu options'}
      >
        {entries.length > 0 ? (
          renderedRows
        ) : (
          <div className="workbench-create-menu__empty" data-testid="create-menu-empty">
            No matching tabs, files, or commands.
          </div>
        )}
      </div>
    </div>
  );
};
