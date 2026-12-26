import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Server } from 'lucide-react';
import { TerminalView } from './TerminalView';
import { RemoteXtermSurface } from './terminal/RemoteXtermSurface';
import type { DockHostTarget } from '../../lib/remote/dockHostTarget';
import { BrandLogo } from './agents/engineMetadata';
import {
  MoreHorizontalIcon,
  PlusIcon,
  SquareTerminalIcon,
} from '../code/codeIcons';
import { CheckGlyph } from '../dockIcons';
import { markTerminalRead } from '../../lib/terminalRegistry';
import { useMessages } from '../../lib/i18n';
import { codeTerminalMessages } from '../../lib/i18n/messages/codeTerminal';
import './dock-terminal.css';

export interface DockTerminalEngineOption {
  id: string;
  label: string;
  isAgent?: boolean;
}

export const DOCK_TERMINAL_ENGINES: readonly DockTerminalEngineOption[] = [
  { id: 'powershell', label: 'PowerShell' },
  { id: 'gentle-shell', label: 'Gentle Shell' },
  { id: 'antigravity', label: 'Antigravity (agy)', isAgent: true },
  { id: 'claude-code', label: 'Claude Code', isAgent: true },
  { id: 'codex', label: 'Codex', isAgent: true },
  { id: 'gemini', label: 'Gemini CLI', isAgent: true },
];

function getEngineLabel(engine: string): string {
  const normalized = engine.trim().toLowerCase();
  const match = DOCK_TERMINAL_ENGINES.find((opt) => opt.id === normalized);
  if (match) return match.label;
  return engine || 'PowerShell';
}

function isAgentCliEngine(engine: string): boolean {
  const normalized = engine.trim().toLowerCase();
  return DOCK_TERMINAL_ENGINES.some((opt) => opt.id === normalized && opt.isAgent);
}

export interface DockTerminalViewProps {
  tabId: string;
  sessionId: string;
  title: string;
  engine: string;
  workspaceId: string | null;
  workspaceName?: string | null;
  hostTarget?: DockHostTarget | null;
  isFocused?: boolean;
  isResizingOrGliding?: boolean;
  onRenameTab: (nextTitle: string) => void;
  onChangeEngine: (nextEngine: string) => void;
  onNewTerminalTab: () => void;
}

export const DockTerminalView: React.FC<DockTerminalViewProps> = ({
  tabId,
  sessionId,
  title,
  engine,
  workspaceId,
  workspaceName,
  hostTarget = null,
  isFocused = true,
  isResizingOrGliding = false,
  onRenameTab,
  onChangeEngine,
  onNewTerminalTab,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'running' | 'exited' | 'terminated'>('idle');
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuRect, setMenuRect] = useState<DOMRect | null>(null);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(title);
  const actionsBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevResizingRef = useRef(isResizingOrGliding);

  useEffect(() => {
    if (!isRenaming) {
      setRenameDraft(title);
    }
  }, [title, isRenaming]);

  // Refit terminal grid cleanly when RightDock width drag or open/switch glide settles.
  useEffect(() => {
    const wasMoving = prevResizingRef.current;
    prevResizingRef.current = isResizingOrGliding;
    if (wasMoving && !isResizingOrGliding) {
      const rafId = window.requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent('kite:terminal-command', {
            detail: { sessionId, command: 'refresh' },
          })
        );
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [isResizingOrGliding, sessionId]);

  useEffect(() => {
    if (!isFocused || isRenaming || menuOpen) return;
    if (typeof document !== 'undefined') {
      if (document.hidden || document.visibilityState === 'hidden') return;
      if (typeof document.hasFocus === 'function' && !document.hasFocus()) return;
    }
    markTerminalRead(sessionId);
  }, [isFocused, isRenaming, menuOpen, sessionId]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  const dispatchCommand = useCallback(
    (command: 'font-larger' | 'font-smaller' | 'clear' | 'interrupt' | 'restart' | 'refresh') => {
      window.dispatchEvent(
        new CustomEvent('kite:terminal-command', {
          detail: { sessionId, command },
        })
      );
    },
    [sessionId]
  );

  const commitRename = useCallback(
    (rawValue: string) => {
      const trimmed = rawValue.trim();
      setIsRenaming(false);
      if (trimmed && trimmed !== title) {
        onRenameTab(trimmed);
      } else {
        setRenameDraft(title);
      }
    },
    [onRenameTab, title]
  );

  const openActionsMenu = useCallback(() => {
    setMenuRect(actionsBtnRef.current?.getBoundingClientRect() ?? null);
    setMenuOpen((prev) => !prev);
  }, []);

  const normalizedEngine = engine?.trim() || 'powershell';
  const engineLabel = getEngineLabel(normalizedEngine);
  const statusLabel =
    status === 'connecting'
      ? t('statusConnecting')
      : status === 'running'
      ? t('statusRunning')
      : status === 'exited'
      ? t('statusExited')
      : status === 'terminated'
      ? t('statusTerminated')
      : t('statusIdle');
  const menuStyle: React.CSSProperties = menuRect
    ? {
        top: `${Math.min(menuRect.bottom + 4, Math.max(12, window.innerHeight - 360))}px`,
        right: `${Math.max(8, window.innerWidth - menuRect.right)}px`,
      }
    : { top: '44px', right: '8px' };

  const isRemoteHost = hostTarget?.kind === 'remote';
  const resolvedMetaLabel = isRemoteHost
    ? hostTarget.remoteWorkspaceName
      ? `${hostTarget.nodeName} · ${hostTarget.remoteWorkspaceName}`
      : hostTarget.nodeName
    : workspaceName
      ? `${engineLabel} · ${workspaceName}`
      : engineLabel;

  return (
    <section
      className="dock-terminal"
      aria-label={t('dockTerminalAria', { title })}
      data-testid="dock-terminal-view"
      data-session-id={sessionId}
      data-engine={isRemoteHost ? 'remote-pty' : normalizedEngine}
      data-remote-node-id={isRemoteHost ? hostTarget.nodeId : undefined}
    >
      <header className="dock-terminal__header">
        {isRenaming ? (
          <form
            className="dock-terminal__rename"
            onSubmit={(e) => {
              e.preventDefault();
              commitRename(renameDraft);
            }}
          >
            <input
              autoFocus
              type="text"
              className="dock-terminal__rename-input"
              aria-label={t('dockTerminalTabNameAria')}
              value={renameDraft}
              maxLength={48}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => commitRename(renameDraft)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setIsRenaming(false);
                  setRenameDraft(title);
                }
              }}
            />
          </form>
        ) : (
          <div className="dock-terminal__identity">
            <span
              className="dock-terminal__dot"
              data-status={status}
              title={t('dockTerminalStatusTitle', { status: statusLabel })}
              aria-hidden="true"
            />
            {isRemoteHost ? (
              <Server size={13} aria-hidden="true" />
            ) : isAgentCliEngine(normalizedEngine) ? (
              <BrandLogo engine={normalizedEngine} size={13} />
            ) : (
              <SquareTerminalIcon size={13} />
            )}
            <span
              className="dock-terminal__title"
              title={t('dockTerminalDoubleClickRename', { title })}
              onDoubleClick={() => {
                setRenameDraft(title);
                setIsRenaming(true);
              }}
            >
              {title}
            </span>
            <span
              className="dock-terminal__meta"
              data-testid={isRemoteHost ? 'dock-terminal-remote-host' : undefined}
              title={resolvedMetaLabel}
            >
              {resolvedMetaLabel}
            </span>
          </div>
        )}

        <div className="dock-terminal__actions">
          <button
            ref={actionsBtnRef}
            type="button"
            className={`dock-terminal__action-btn${menuOpen ? ' dock-terminal__action-btn--open' : ''}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t('dockTerminalActionsAria')}
            title={t('dockTerminalActionsAria')}
            onClick={openActionsMenu}
          >
            <MoreHorizontalIcon size={14} />
          </button>
          <button
            type="button"
            className="dock-terminal__action-btn"
            aria-label={t('dockNewTerminalTabAria')}
            title={t('dockNewTerminalTabAria')}
            onClick={onNewTerminalTab}
          >
            <PlusIcon size={12} />
          </button>
        </div>
      </header>

      <div className="dock-terminal__body">
        {isRemoteHost ? (
          <RemoteXtermSurface
            key={`remote:${hostTarget.nodeId}:${hostTarget.remoteWorkspaceId ?? ''}:${sessionId}`}
            sessionId={sessionId}
            nodeId={hostTarget.nodeId}
            workspaceId={hostTarget.remoteWorkspaceId}
            isFocused={isFocused && !isRenaming && !menuOpen}
            onStatusChange={setStatus}
          />
        ) : (
          <TerminalView
            key={sessionId}
            chrome="pane"
            workspaceId={workspaceId}
            paneId={tabId}
            sessionId={sessionId}
            initialEngine={normalizedEngine}
            title={title}
            isFocused={isFocused && !isRenaming && !menuOpen}
            onStatusChange={setStatus}
          />
        )}
      </div>

      {menuOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <div
              className="dock-terminal__menu-backdrop"
              onClick={() => setMenuOpen(false)}
            />
            <div
              role="menu"
              aria-label={t('dockTerminalActionsMenuAria')}
              className="ui-menu ui-menu--plain dock-terminal__menu"
              style={menuStyle}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="ui-menu__header" role="presentation">
                <span className="ui-menu__title">{title}</span>
                <span className="ui-menu__subtitle">
                  {workspaceName ? `${workspaceName} · ${engineLabel}` : engineLabel}
                </span>
              </div>
              <div className="ui-menu__rule" aria-hidden="true" />

              <div
                role="menuitem"
                className="ui-menu__row"
                onClick={() => {
                  setMenuOpen(false);
                  dispatchCommand('font-larger');
                }}
              >
                <span className="ui-menu__label">
                  <span className="ui-menu__row-title">{t('biggerText')}</span>
                </span>
              </div>
              <div
                role="menuitem"
                className="ui-menu__row"
                onClick={() => {
                  setMenuOpen(false);
                  dispatchCommand('font-smaller');
                }}
              >
                <span className="ui-menu__label">
                  <span className="ui-menu__row-title">{t('smallerText')}</span>
                </span>
              </div>
              <div
                role="menuitem"
                className="ui-menu__row"
                onClick={() => {
                  setMenuOpen(false);
                  setRenameDraft(title);
                  setIsRenaming(true);
                }}
              >
                <span className="ui-menu__label">
                  <span className="ui-menu__row-title">{t('renameEllipsis')}</span>
                </span>
              </div>

              <div className="ui-menu__rule" aria-hidden="true" />

              <div
                role="menuitem"
                className="ui-menu__row"
                onClick={() => {
                  setMenuOpen(false);
                  dispatchCommand('clear');
                }}
              >
                <span className="ui-menu__label">
                  <span className="ui-menu__row-title">{t('clearScreen')}</span>
                </span>
              </div>
              <div
                role="menuitem"
                className="ui-menu__row"
                onClick={() => {
                  setMenuOpen(false);
                  dispatchCommand('interrupt');
                }}
              >
                <span className="ui-menu__label">
                  <span className="ui-menu__row-title">{t('interrupt')}</span>
                </span>
                <span className="ui-menu__shortcut">Ctrl+C</span>
              </div>
              <div
                role="menuitem"
                className="ui-menu__row"
                onClick={() => {
                  setMenuOpen(false);
                  dispatchCommand('restart');
                }}
              >
                <span className="ui-menu__label">
                  <span className="ui-menu__row-title">{t('restart')}</span>
                </span>
              </div>

              <div className="ui-menu__rule" aria-hidden="true" />
              <div className="ui-menu__heading" role="presentation">
                {t('shellEngineHeading')}
              </div>
              {DOCK_TERMINAL_ENGINES.map((opt) => {
                const isSelected = opt.id === normalizedEngine;
                return (
                  <div
                    key={opt.id}
                    role="menuitemradio"
                    aria-checked={isSelected}
                    className="ui-menu__row"
                    onClick={() => {
                      setMenuOpen(false);
                      if (!isSelected) {
                        onChangeEngine(opt.id);
                      }
                    }}
                  >
                    <span className="ui-menu__label">
                      <span className="ui-menu__row-title">{opt.label}</span>
                    </span>
                    {isSelected && (
                      <span className="dock-terminal__menu-check" aria-hidden="true">
                        <CheckGlyph />
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </>,
          document.body
        )}
    </section>
  );
};
