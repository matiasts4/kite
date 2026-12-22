import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot, CheckSquare, ChevronDown, ChevronRight, Clock, Folder, GitBranch,
  Laptop, MessageSquare, Plus, Search, Server, Terminal,
} from 'lucide-react';
import './unified-hierarchy.css';

export type UnifiedSessionKind = 'chat' | 'terminal';
export type UnifiedSessionStatus = 'idle' | 'running' | 'needs-input' | 'error' | 'done';

export interface UnifiedAgentItem {
  id: string;
  name: string;
  role?: string;
  status?: UnifiedSessionStatus;
  active?: boolean;
}

export interface UnifiedSessionItem {
  id: string;
  kind: UnifiedSessionKind;
  title: string;
  status: UnifiedSessionStatus;
  branch?: string;
  model?: string;
  updatedAtMs?: number;
  relativeAge?: string;
}

export interface UnifiedWorktreeNode {
  id: string;
  name: string;
  branch: string;
  path?: string;
  isDefault?: boolean;
  sessions: UnifiedSessionItem[];
}

export interface UnifiedProjectNode {
  id: string;
  name: string;
  path?: string;
  worktrees: UnifiedWorktreeNode[];
}

export interface UnifiedHostNode {
  id: string;
  name: string;
  kind: 'local' | 'remote';
  online?: boolean;
  projects: UnifiedProjectNode[];
}

export interface UnifiedSessionHierarchyProps {
  hosts: UnifiedHostNode[];
  agents: UnifiedAgentItem[];
  activeSessionId?: string | null;
  activeAgentId?: string | null;
  tasksCount?: number;
  routinesActive?: boolean;
  tasksActive?: boolean;
  defaultAgentsHeight?: number;
  minAgentsHeight?: number;
  maxAgentsHeight?: number;
  storageKey?: string;
  onOpenSearch?: () => void;
  onOpenTasks?: () => void;
  onOpenRoutines?: () => void;
  onSelectAgent?: (agent: UnifiedAgentItem) => void;
  onCreateAgent?: () => void;
  onSelectSession?: (s: UnifiedSessionItem, wt: UnifiedWorktreeNode, p: UnifiedProjectNode, h: UnifiedHostNode) => void;
  onCreateSession?: (k: UnifiedSessionKind, wt: UnifiedWorktreeNode, p: UnifiedProjectNode, h: UnifiedHostNode) => void;
}

const DEFAULT_STORAGE_KEY = 'kite.sidebar.agentsSplitHeight';
const DEFAULT_AGENTS_HEIGHT = 152;
const DEFAULT_MIN_HEIGHT = 76;
const DEFAULT_MAX_HEIGHT = 360;

function readPersistedHeight(key: string, fallback: number, min: number, max: number): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const parsed = Number(window.localStorage.getItem(key) ?? NaN);
    if (Number.isFinite(parsed)) return Math.max(min, Math.min(max, parsed));
  } catch { /* ignore storage errors */ }
  return Math.max(min, Math.min(max, fallback));
}

function getShortcutLabel(): string {
  return typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent) ? '⌘K' : 'Ctrl+K';
}

function formatAge(session: UnifiedSessionItem): string {
  if (session.relativeAge) return session.relativeAge;
  if (!session.updatedAtMs) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - session.updatedAtMs) / 60_000));
  if (diffMin < 1) return 'now';
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  return diffHr < 24 ? `${diffHr}h` : `${Math.floor(diffHr / 24)}d`;
}

export const UnifiedSessionHierarchy: React.FC<UnifiedSessionHierarchyProps> = ({
  hosts, agents, activeSessionId = null, activeAgentId = null,
  tasksCount = 0, routinesActive = false, tasksActive = false,
  defaultAgentsHeight = DEFAULT_AGENTS_HEIGHT, minAgentsHeight = DEFAULT_MIN_HEIGHT,
  maxAgentsHeight = DEFAULT_MAX_HEIGHT, storageKey = DEFAULT_STORAGE_KEY,
  onOpenSearch, onOpenTasks, onOpenRoutines, onSelectAgent, onCreateAgent,
  onSelectSession, onCreateSession,
}) => {
  const [agentsHeight, setAgentsHeight] = useState<number>(() =>
    readPersistedHeight(storageKey, defaultAgentsHeight, minAgentsHeight, maxAgentsHeight)
  );
  const [dragging, setDragging] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const treeRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  const clampHeight = useCallback(
    (v: number) => Math.max(minAgentsHeight, Math.min(maxAgentsHeight, Math.round(v))),
    [minAgentsHeight, maxAgentsHeight]
  );

  const persistHeight = useCallback((v: number) => {
    if (typeof window === 'undefined') return;
    try { window.localStorage.setItem(storageKey, String(v)); } catch { /* ignore storage errors */ }
  }, [storageKey]);

  const applyHeight = useCallback((v: number, persist: boolean) => {
    const next = clampHeight(v);
    setAgentsHeight(next);
    if (persist) persistHeight(next);
  }, [clampHeight, persistHeight]);

  useEffect(() => {
    if (!dragging || typeof window === 'undefined') return undefined;
    const onMove = (e: PointerEvent) => {
      if (dragRef.current) applyHeight(dragRef.current.startHeight + (e.clientY - dragRef.current.startY), false);
    };
    const onUp = (e: PointerEvent) => {
      if (dragRef.current) applyHeight(dragRef.current.startHeight + (e.clientY - dragRef.current.startY), true);
      dragRef.current = null;
      setDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging, applyHeight]);

  const handleResizerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); applyHeight(agentsHeight + 16, true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); applyHeight(agentsHeight - 16, true); }
    else if (e.key === 'Home') { e.preventDefault(); applyHeight(minAgentsHeight, true); }
    else if (e.key === 'End') { e.preventDefault(); applyHeight(maxAgentsHeight, true); }
  };

  const toggleNode = (key: string) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const handleTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]');
    if (!target || !treeRef.current) return;
    const items = Array.from(treeRef.current.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const idx = items.indexOf(target);
    if (idx < 0) return;

    if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, idx + 1)]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(0, idx - 1)]?.focus(); }
    else if (e.key === 'ArrowRight' && target.dataset.nodeKey && target.getAttribute('aria-expanded') === 'false') {
      e.preventDefault();
      setCollapsed((prev) => ({ ...prev, [target.dataset.nodeKey!]: false }));
    } else if (e.key === 'ArrowLeft' && target.dataset.nodeKey && target.getAttribute('aria-expanded') === 'true') {
      e.preventDefault();
      setCollapsed((prev) => ({ ...prev, [target.dataset.nodeKey!]: true }));
    }
  };

  const rootStyle = { '--ush-agents-height': `${agentsHeight}px` } as React.CSSProperties;

  return (
    <aside className="ush-root" style={rootStyle} data-testid="unified-session-hierarchy" aria-label="Workspace navigation">
      <div className="ush-quick-nav">
        <button type="button" className="ush-search-btn" data-testid="ush-search-btn" onClick={() => onOpenSearch?.()}>
          <Search size={13} aria-hidden="true" />
          <span className="ush-search-label">Search…</span>
          <kbd className="ush-kbd" aria-hidden="true">{getShortcutLabel()}</kbd>
        </button>
        <button
          type="button"
          className={`ush-quick-item${tasksActive ? ' ush-quick-item--active' : ''}`}
          data-testid="ush-tasks-btn"
          aria-pressed={tasksActive}
          onClick={() => onOpenTasks?.()}
        >
          <CheckSquare size={14} aria-hidden="true" />
          <span className="ush-quick-label">Tasks</span>
          {tasksCount > 0 && <span className="ush-badge" data-testid="ush-tasks-badge">{tasksCount}</span>}
        </button>
        <button
          type="button"
          className={`ush-quick-item${routinesActive ? ' ush-quick-item--active' : ''}`}
          data-testid="ush-routines-btn"
          aria-pressed={routinesActive}
          onClick={() => onOpenRoutines?.()}
        >
          <Clock size={14} aria-hidden="true" />
          <span className="ush-quick-label">Routines</span>
        </button>
      </div>

      <section className="ush-agents-section" data-testid="ush-agents-section" aria-label="Autonomous agents">
        <div className="ush-section-head">
          <span className="ush-section-title"><Bot size={12} aria-hidden="true" /><span>Agents</span></span>
          {onCreateAgent && (
            <button type="button" className="ush-icon-btn" aria-label="Create specialist agent" onClick={onCreateAgent}>
              <Plus size={13} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="ush-agents-list">
          {agents.length === 0 ? (
            <div className="ush-empty-card" data-testid="ush-agents-empty">
              <span>No specialist agents yet. Create one to automate recurring workflows.</span>
              {onCreateAgent && (
                <button type="button" className="ush-empty-cta" data-testid="ush-agents-create-btn" onClick={onCreateAgent}>
                  <Plus size={12} aria-hidden="true" /><span>Create specialist</span>
                </button>
              )}
            </div>
          ) : (
            agents.map((agent) => {
              const isActive = agent.active || agent.id === activeAgentId;
              return (
                <button
                  key={agent.id}
                  type="button"
                  data-testid={`ush-agent-${agent.id}`}
                  aria-pressed={isActive}
                  className={`ush-agent-row${isActive ? ' ush-agent-row--active' : ''}`}
                  onClick={() => onSelectAgent?.(agent)}
                >
                  <span className="ush-status-dot" data-status={agent.status ?? 'idle'} aria-hidden="true" />
                  <span className="ush-agent-meta">
                    <span className="ush-agent-name">{agent.name}</span>
                    {agent.role && <span className="ush-agent-role">{agent.role}</span>}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>

      <div
        role="separator" aria-orientation="horizontal" aria-label="Resize agents section"
        aria-valuenow={agentsHeight} aria-valuemin={minAgentsHeight} aria-valuemax={maxAgentsHeight}
        tabIndex={0} data-testid="ush-agents-resizer" data-dragging={dragging ? 'true' : 'false'}
        className="ush-resizer"
        onPointerDown={(e) => { e.preventDefault(); dragRef.current = { startY: e.clientY, startHeight: agentsHeight }; setDragging(true); }}
        onKeyDown={handleResizerKeyDown}
      />

      <section className="ush-tree-section" aria-label="Projects and sessions">
        <div ref={treeRef} role="tree" aria-label="Hosts, projects, worktrees, and sessions" className="ush-tree" onKeyDown={handleTreeKeyDown}>
          {hosts.map((host) => {
            const hostKey = `host:${host.id}`;
            const hostOpen = !collapsed[hostKey];
            const HostIcon = host.kind === 'local' ? Laptop : Server;
            return (
              <div key={host.id} role="group">
                <button type="button" role="treeitem" aria-expanded={hostOpen} data-node-key={hostKey} data-testid={`ush-host-${host.id}`} className="ush-tree-row ush-tree-row--host" onClick={() => toggleNode(hostKey)}>
                  {hostOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                  <HostIcon size={12} aria-hidden="true" />
                  <span className="ush-tree-label">{host.name}</span>
                  <span className="ush-status-dot" data-status={host.online === false ? 'error' : 'done'} aria-hidden="true" />
                </button>
                {hostOpen && host.projects.map((project) => {
                  const projKey = `project:${host.id}:${project.id}`;
                  const projOpen = !collapsed[projKey];
                  return (
                    <div key={project.id} role="group">
                      <button type="button" role="treeitem" aria-expanded={projOpen} data-node-key={projKey} data-testid={`ush-project-${project.id}`} className="ush-tree-row ush-tree-row--project" onClick={() => toggleNode(projKey)}>
                        {projOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                        <Folder size={13} aria-hidden="true" />
                        <span className="ush-tree-label">{project.name}</span>
                      </button>
                      {projOpen && project.worktrees.map((wt) => {
                        const wtKey = `wt:${host.id}:${project.id}:${wt.id}`;
                        const wtOpen = !collapsed[wtKey];
                        return (
                          <div key={wt.id} role="group">
                            <div
                              role="treeitem" tabIndex={0} aria-expanded={wtOpen} data-node-key={wtKey} data-testid={`ush-worktree-${wt.id}`}
                              className="ush-tree-row ush-tree-row--worktree"
                              onClick={() => toggleNode(wtKey)}
                              onKeyDown={(e) => {
                                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                                  e.preventDefault(); toggleNode(wtKey);
                                }
                              }}
                            >
                              {wtOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                              <GitBranch size={12} aria-hidden="true" />
                              {wt.branch && wt.branch === wt.name ? (
                                <span
                                  className="ush-tree-label ush-tree-label--mono"
                                  data-testid={`ush-worktree-branch-${wt.id}`}
                                  title={wt.branch}
                                >
                                  {wt.name}
                                </span>
                              ) : (
                                <>
                                  <span className="ush-tree-label">{wt.name}</span>
                                  {wt.branch && (
                                    <span
                                      className="ush-worktree-branch"
                                      data-testid={`ush-worktree-branch-${wt.id}`}
                                      title={wt.branch}
                                    >
                                      {wt.branch}
                                    </span>
                                  )}
                                </>
                              )}
                              {onCreateSession && (
                                <span className="ush-row-actions">
                                  <button type="button" className="ush-inline-action" data-testid={`ush-worktree-add-chat-${wt.id}`} aria-label={`New chat in ${wt.name}`} title="New chat" onClick={(e) => { e.stopPropagation(); onCreateSession('chat', wt, project, host); }}>
                                    <Plus size={11} aria-hidden="true" />
                                  </button>
                                  <button type="button" className="ush-inline-action" data-testid={`ush-worktree-add-terminal-${wt.id}`} aria-label={`New terminal in ${wt.name}`} title="New terminal" onClick={(e) => { e.stopPropagation(); onCreateSession('terminal', wt, project, host); }}>
                                    <Terminal size={11} aria-hidden="true" />
                                  </button>
                                </span>
                              )}
                            </div>
                            {wtOpen && wt.sessions.map((session) => {
                              const isSelected = session.id === activeSessionId;
                              const distinctBranch =
                                session.branch && session.branch !== wt.branch ? session.branch : undefined;
                              const age = formatAge(session);
                              return (
                                <button
                                  key={session.id} type="button" role="treeitem" aria-selected={isSelected}
                                  data-testid={`ush-session-${session.id}`} data-session-kind={session.kind}
                                  className={`ush-tree-row ush-tree-row--session${isSelected ? ' ush-tree-row--selected' : ''}`}
                                  onClick={() => onSelectSession?.(session, wt, project, host)}
                                >
                                  <span className="ush-status-dot" data-status={session.status} aria-hidden="true" />
                                  {session.kind === 'terminal' ? <Terminal size={12} aria-hidden="true" /> : <MessageSquare size={12} aria-hidden="true" />}
                                  <span className="ush-session-body">
                                    <span className="ush-session-title">{session.title}</span>
                                    {(distinctBranch || session.model) && (
                                      <span className="ush-session-meta">
                                        {distinctBranch && (
                                          <span
                                            className="ush-session-branch"
                                            data-testid={`ush-session-branch-${session.id}`}
                                            title={distinctBranch}
                                          >
                                            {distinctBranch}
                                          </span>
                                        )}
                                        {distinctBranch && session.model && <span aria-hidden="true">·</span>}
                                        {session.model && <span>{session.model}</span>}
                                      </span>
                                    )}
                                  </span>
                                  {age && <span className="ush-age">{age}</span>}
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </section>
    </aside>
  );
};

export default UnifiedSessionHierarchy;
