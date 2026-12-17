import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  FileCode2,
  FileText,
  Folder,
  MessageSquare,
  Search,
  X,
} from 'lucide-react';
import { isTauriEnvironment } from '../../lib/ipc/core';
import { listWorkspaceEntries } from '../../lib/ipc/files';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import type { AgentProfile, Workspace } from '../../types';
import './omni-search-modal.css';

export type OmniSearchTab = 'all' | 'threads' | 'files' | 'specs' | 'agents';

export interface OmniSearchThreadItem {
  id: string;
  title: string;
  workspaceId?: string | null;
  snippet?: string;
  updatedAtMs?: number;
}

export interface OmniSearchFileMatch {
  path: string;
  workspaceId?: string | null;
  line?: number;
  snippet?: string;
}

export interface OmniSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeWorkspaceId?: string | null;
  workspaces?: Workspace[];
  threads?: OmniSearchThreadItem[];
  agents?: AgentProfile[];
  searchFiles?: (
    query: string,
    workspaceId?: string | null
  ) => Promise<OmniSearchFileMatch[]>;
  onSelectThread?: (threadId: string, workspaceId?: string | null) => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onOpenFile?: (path: string, workspaceId?: string | null, line?: number) => void;
  onSelectAgent?: (agentId: string) => void;
}

type OmniResultKind = 'workspace' | 'thread' | 'file' | 'spec' | 'agent';

interface OmniSearchResult {
  id: string;
  kind: OmniResultKind;
  title: string;
  subtitle?: string;
  badge: string;
  score: number;
  run: () => void;
}

const TABS: ReadonlyArray<{ id: OmniSearchTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'threads', label: 'Threads' },
  { id: 'files', label: 'Files' },
  { id: 'specs', label: 'Specs' },
  { id: 'agents', label: 'Agents' },
];

function scoreQueryMatch(query: string, primary: string, secondary?: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const p = primary.toLowerCase();
  const s = (secondary ?? '').toLowerCase();
  if (p === q) return 100;
  if (p.startsWith(q)) return 80;
  if (p.includes(q)) return 60;
  if (s.includes(q)) return 35;

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const combined = `${p} ${s}`;
    if (tokens.every((token) => combined.includes(token))) {
      return 45;
    }
  }
  return 0;
}

function renderHighlighted(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q || !text) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const idx = lower.indexOf(qLower);
  if (idx === -1) return text;

  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + q.length);
  const after = text.slice(idx + q.length);
  return (
    <>
      {before}
      <mark className="omni-search__mark">{match}</mark>
      {after}
    </>
  );
}

/**
 * Registers the global `Ctrl+Shift+F` / `Cmd+Shift+F` shortcut to toggle OmniSearch.
 */
export function useOmniSearchShortcut(onToggle: () => void): void {
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const isMod = event.ctrlKey || event.metaKey;
      if (isMod && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        onToggleRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}

export const OmniSearchModal: React.FC<OmniSearchModalProps> = ({
  isOpen,
  onClose,
  activeWorkspaceId,
  workspaces = [],
  threads = [],
  agents = [],
  searchFiles,
  onSelectThread,
  onSelectWorkspace,
  onOpenFile,
  onSelectAgent,
}) => {
  const oddSpecs = useModHostSlice('oddSpecs');
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState<OmniSearchTab>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [fileMatches, setFileMatches] = useState<OmniSearchFileMatch[]>([]);
  const [isSearchingFiles, setIsSearchingFiles] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveTab('all');
      setSelectedIndex(0);
      setFileMatches([]);
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [isOpen]);

  // Live workspace file search with graceful offline fallback
  useEffect(() => {
    if (!isOpen) return undefined;
    const trimmed = query.trim();
    if (!trimmed) {
      setFileMatches([]);
      setIsSearchingFiles(false);
      return undefined;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setIsSearchingFiles(true);
      try {
        if (searchFiles) {
          const matches = await searchFiles(trimmed, activeWorkspaceId);
          if (!cancelled) {
            setFileMatches(Array.isArray(matches) ? matches.slice(0, 30) : []);
          }
          return;
        }
        if (activeWorkspaceId && isTauriEnvironment()) {
          const entries = await listWorkspaceEntries(activeWorkspaceId, { maxFiles: 250 });
          const lower = trimmed.toLowerCase();
          const matched = (entries.files ?? [])
            .filter((filePath) => filePath.toLowerCase().includes(lower))
            .slice(0, 25)
            .map((filePath) => ({
              path: filePath,
              workspaceId: activeWorkspaceId,
            }));
          if (!cancelled) {
            setFileMatches(matched);
          }
          return;
        }
        if (!cancelled) {
          setFileMatches([]);
        }
      } catch (err) {
        console.warn('[OmniSearch] File search fallback triggered:', err);
        if (!cancelled) {
          setFileMatches([]);
        }
      } finally {
        if (!cancelled) {
          setIsSearchingFiles(false);
        }
      }
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, query, activeWorkspaceId, searchFiles]);

  const workspaceNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      map.set(ws.id, ws.displayName);
    }
    return map;
  }, [workspaces]);

  const allResults = useMemo<OmniSearchResult[]>(() => {
    const items: OmniSearchResult[] = [];

    for (const ws of workspaces) {
      const score = scoreQueryMatch(query, ws.displayName, ws.id);
      if (score <= 0) continue;
      items.push({
        id: `ws-${ws.id}`,
        kind: 'workspace',
        title: ws.displayName,
        subtitle: ws.pinned ? 'Pinned workspace' : 'Workspace',
        badge: 'Workspace',
        score: score + (ws.pinned ? 4 : 0),
        run: () => onSelectWorkspace?.(ws.id),
      });
    }

    for (const thread of threads) {
      const wsName = thread.workspaceId ? workspaceNameById.get(thread.workspaceId) : undefined;
      const subtitle = [wsName, thread.snippet].filter(Boolean).join(' · ') || 'Thread';
      const score = scoreQueryMatch(query, thread.title, subtitle);
      if (score <= 0) continue;
      items.push({
        id: `thread-${thread.id}`,
        kind: 'thread',
        title: thread.title,
        subtitle,
        badge: 'Thread',
        score,
        run: () => onSelectThread?.(thread.id, thread.workspaceId ?? null),
      });
    }

    for (const spec of oddSpecs) {
      const subtitle = `${spec.relativePath} · ${spec.completedTasks}/${spec.totalTasks} tasks`;
      const score = scoreQueryMatch(query, spec.title, `${spec.slug} ${spec.relativePath}`);
      if (score <= 0) continue;
      items.push({
        id: `spec-${spec.id}`,
        kind: 'spec',
        title: spec.title,
        subtitle,
        badge: 'ODD Spec',
        score,
        run: () => onOpenFile?.(spec.relativePath, activeWorkspaceId ?? null),
      });
    }

    for (const agent of agents) {
      const subtitle = `${agent.engine}${agent.purpose ? ` · ${agent.purpose}` : ''}`;
      const score = scoreQueryMatch(query, agent.name, subtitle);
      if (score <= 0) continue;
      items.push({
        id: `agent-${agent.id}`,
        kind: 'agent',
        title: agent.name,
        subtitle,
        badge: 'Agent',
        score,
        run: () => onSelectAgent?.(agent.id),
      });
    }

    for (const match of fileMatches) {
      const lineSuffix = match.line !== undefined ? `:${match.line}` : '';
      items.push({
        id: `file-${match.workspaceId ?? 'ws'}-${match.path}-${match.line ?? 0}`,
        kind: 'file',
        title: `${match.path}${lineSuffix}`,
        subtitle: match.snippet || 'Workspace file',
        badge: 'File',
        score: 70,
        run: () => onOpenFile?.(match.path, match.workspaceId ?? activeWorkspaceId ?? null, match.line),
      });
    }

    return items.sort((a, b) => b.score - a.score);
  }, [
    workspaces,
    threads,
    oddSpecs,
    agents,
    fileMatches,
    query,
    workspaceNameById,
    activeWorkspaceId,
    onSelectWorkspace,
    onSelectThread,
    onOpenFile,
    onSelectAgent,
  ]);

  const countsByTab = useMemo(() => {
    const counts: Record<OmniSearchTab, number> = {
      all: allResults.length,
      threads: 0,
      files: 0,
      specs: 0,
      agents: 0,
    };
    for (const item of allResults) {
      if (item.kind === 'thread') counts.threads += 1;
      else if (item.kind === 'file') counts.files += 1;
      else if (item.kind === 'spec') counts.specs += 1;
      else if (item.kind === 'agent') counts.agents += 1;
    }
    return counts;
  }, [allResults]);

  const visibleResults = useMemo(() => {
    if (activeTab === 'all') return allResults;
    const kindByTab: Record<Exclude<OmniSearchTab, 'all'>, OmniResultKind> = {
      threads: 'thread',
      files: 'file',
      specs: 'spec',
      agents: 'agent',
    };
    const targetKind = kindByTab[activeTab];
    return allResults.filter((item) => item.kind === targetKind);
  }, [allResults, activeTab]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [visibleResults.length, activeTab, query]);

  useEffect(() => {
    if (!listRef.current) return;
    const selectedEl = listRef.current.querySelector(
      `[data-omni-index="${selectedIndex}"]`
    ) as HTMLElement | null;
    if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
      selectedEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  const executeResult = (item: OmniSearchResult | undefined) => {
    if (!item) return;
    item.run();
    onClose();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, visibleResults.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex(
        (prev) => (prev - 1 + Math.max(1, visibleResults.length)) % Math.max(1, visibleResults.length)
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      executeResult(visibleResults[selectedIndex]);
    }
  };

  if (!isOpen) return null;

  const renderKindIcon = (kind: OmniResultKind) => {
    switch (kind) {
      case 'workspace':
        return <Folder size={14} />;
      case 'thread':
        return <MessageSquare size={14} />;
      case 'file':
        return <FileCode2 size={14} />;
      case 'spec':
        return <FileText size={14} />;
      case 'agent':
        return <Bot size={14} />;
    }
  };

  return (
    <div
      className="omni-search-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="omni-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Global OmniSearch"
        onKeyDown={handleKeyDown}
      >
        <div className="omni-search-header">
          <Search size={16} className="omni-search-header__icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="omni-search-header__input"
            placeholder="Search workspaces, threads, files, ODD specs, and agents..."
            aria-label="Search across Kite"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            type="button"
            className="omni-search-header__close"
            aria-label="Close OmniSearch"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="omni-search-tabs" role="tablist" aria-label="Search result filters">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`omni-search-tab${activeTab === tab.id ? ' omni-search-tab--active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="omni-search-tab__count">{countsByTab[tab.id]}</span>
            </button>
          ))}
        </div>

        <div className="omni-search-list" ref={listRef} role="listbox" aria-label="Search results">
          {visibleResults.length === 0 ? (
            <div className="omni-search-empty">
              {isSearchingFiles ? 'Searching workspace files...' : 'No matching results found.'}
            </div>
          ) : (
            visibleResults.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === selectedIndex}
                data-omni-index={idx}
                className={`omni-search-item${
                  idx === selectedIndex ? ' omni-search-item--selected' : ''
                }`}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => executeResult(item)}
              >
                <div className="omni-search-item__lead">
                  <span className="omni-search-item__icon" aria-hidden="true">
                    {renderKindIcon(item.kind)}
                  </span>
                  <div className="omni-search-item__body">
                    <span className="omni-search-item__title">
                      {renderHighlighted(item.title, query)}
                    </span>
                    {item.subtitle ? (
                      <span className="omni-search-item__snippet">
                        {renderHighlighted(item.subtitle, query)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <span className="omni-search-item__badge">{item.badge}</span>
              </button>
            ))
          )}
        </div>

        <div className="omni-search-footer">
          <div className="omni-search-footer__hints">
            <span>
              <kbd className="omni-search-kbd">↑</kbd> <kbd className="omni-search-kbd">↓</kbd>{' '}
              Navigate
            </span>
            <span>
              <kbd className="omni-search-kbd">↵</kbd> Open
            </span>
            <span>
              <kbd className="omni-search-kbd">Esc</kbd> Close
            </span>
          </div>
          <span>
            <kbd className="omni-search-kbd">Ctrl+Shift+F</kbd>
          </span>
        </div>
      </div>
    </div>
  );
};
