import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Zap } from 'lucide-react';
import { invokeCommand } from '../../../lib/ipc';
import { type TerminalAppearancePrefs } from '../../../lib/terminalAppearancePrefs';
import { useMessages } from '../../../lib/i18n';
import { codeTerminalMessages } from '../../../lib/i18n/messages/codeTerminal';
import type { QuickCommand } from '../../../lib/terminalUx/quickCommandsStore';
import { QuickCommandsPopover } from '../../terminal-ux/QuickCommandsPopover';
import { CHAT_INSERT_DRAFT_EVENT } from '../../terminal-ux/useTerminalUxOverlay';
import {
  CloseIcon,
  FolderIcon,
  PlayIcon,
  RotateCwIcon,
  SpinnerIcon,
  SquareIcon,
  TerminalIcon,
  TrashIcon,
} from './terminalIcons';

export interface TerminalToolbarProps {
  customTitle?: string;
  oscTitle?: string;
  sessionId?: string;
  appearance?: TerminalAppearancePrefs;
  status: 'idle' | 'connecting' | 'running' | 'exited' | 'terminated';
  exitCode: number | null;
  workspaceId?: string | null;
  engine: string;
  setEngine: (engine: string) => void;
  onClear: () => void;
  onRestart: () => void;
  onTerminate: () => void;
  onLaunch: () => void;
  onClose?: () => void;
  onRunQuickCommand?: (command: QuickCommand) => void;
}

export const TerminalToolbar: React.FC<TerminalToolbarProps> = ({
  customTitle,
  oscTitle,
  sessionId,
  status,
  exitCode,
  workspaceId,
  engine,
  setEngine,
  onClear,
  onRestart,
  onTerminate,
  onLaunch,
  onClose,
  onRunQuickCommand,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  const [quickCommandsOpen, setQuickCommandsOpen] = useState(false);
  const quickCommandsWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!quickCommandsOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (quickCommandsWrapRef.current && !quickCommandsWrapRef.current.contains(event.target as Node)) {
        setQuickCommandsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [quickCommandsOpen]);

  const handleRunQuickCommand = useCallback(
    (command: QuickCommand) => {
      setQuickCommandsOpen(false);
      if (onRunQuickCommand) {
        onRunQuickCommand(command);
        return;
      }
      if (command.kind === 'prompt') {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent(CHAT_INSERT_DRAFT_EVENT, {
              detail: { text: command.body, source: 'terminal-quick-command', sessionId, workspaceId },
            }),
          );
        }
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(command.body).catch((err) => {
            console.warn('[TerminalToolbar] Clipboard write failed:', err);
          });
        }
        return;
      }
      if (!sessionId) return;
      const input = command.executeOnRun ? `${command.body}\r` : command.body;
      void invokeCommand('write_terminal', { sessionId, input }).catch((err) => {
        console.warn('[TerminalToolbar] Failed to send quick command:', err);
      });
    },
    [onRunQuickCommand, sessionId, workspaceId],
  );

  return (
    <header className="terminal-toolbar">
      <div className="terminal-toolbar__left">
        <div className="terminal-toolbar__icon">
          <TerminalIcon size={14} />
        </div>
        <span className="terminal-toolbar__title">{customTitle || oscTitle || t('conptyTerminalTitle')}</span>
        <span className="terminal-session-badge" title={sessionId || t('idleSessionTitle')}>
          {sessionId ? `[${sessionId}]` : t('idleSessionTag')}
        </span>
        <span className={`terminal-status-pill terminal-status-pill--${status}`}>
          <span className="terminal-status-dot" />
          <span>
            {status === 'running'
              ? t('statusActive')
              : status === 'connecting'
              ? t('statusConnecting')
              : status === 'exited'
              ? t('statusExitedWithCode', { code: exitCode ?? 0 })
              : status === 'terminated'
              ? t('statusTerminated')
              : t('statusIdle')}
          </span>
        </span>
        {workspaceId && (
          <span className="terminal-workspace-tag" title={t('workspaceTagTitle', { workspaceId })}>
            <FolderIcon size={11} />
            <span>{workspaceId}</span>
          </span>
        )}
      </div>

      <div className="terminal-toolbar__right">
        {/* kite-design-ok: pre-existing compact engine picker preserved during i18n rollout expires=2027-06-01 */}
        <select
          value={engine}
          onChange={(e) => setEngine(e.target.value)}
          disabled={status === 'running' || status === 'connecting'}
          className="terminal-engine-select"
          title={t('selectTerminalShellEngineTitle')}
          aria-label={t('selectTerminalShellEngineTitle')}
        >
          <option value="powershell">PowerShell</option>
          <option value="gentle-shell">Gentle Shell</option>
          <option value="antigravity">Antigravity (agy)</option>
          <option value="claude-code">Claude Code</option>
          <option value="codex">Codex</option>
          <option value="gemini">Gemini CLI</option>
        </select>

        <div ref={quickCommandsWrapRef} style={{ position: 'relative' }}>
          <button
            onClick={() => setQuickCommandsOpen((prev) => !prev)}
            className="terminal-btn terminal-btn--ghost"
            title="Quick Commands"
            aria-label="Quick Commands"
            aria-haspopup="dialog"
            aria-expanded={quickCommandsOpen}
            type="button"
          >
            <Zap size={13} aria-hidden="true" />
            <span>Commands</span>
          </button>
          {quickCommandsOpen ? (
            <div style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 90 }}>
              <QuickCommandsPopover
                open={quickCommandsOpen}
                workspaceId={workspaceId}
                onRunCommand={handleRunQuickCommand}
                onClose={() => setQuickCommandsOpen(false)}
              />
            </div>
          ) : null}
        </div>

        <button
          onClick={onClear}
          className="terminal-btn terminal-btn--ghost"
          title={t('clearTerminalOutputTitle')}
          type="button"
        >
          <TrashIcon size={13} />
          <span>{t('clearLabel')}</span>
        </button>

        {status === 'running' ? (
          <>
            <button
              onClick={onRestart}
              className="terminal-btn terminal-btn--secondary"
              title={t('restartTerminalSessionTitle')}
              type="button"
            >
              <RotateCwIcon size={13} />
              <span>{t('restart')}</span>
            </button>
            <button
              onClick={onTerminate}
              className="terminal-btn terminal-btn--danger"
              title={t('terminateTerminalSessionTitle')}
              type="button"
            >
              <SquareIcon size={13} />
              <span>{t('terminateLabel')}</span>
            </button>
          </>
        ) : (
          <button
            onClick={onLaunch}
            disabled={status === 'connecting'}
            className="terminal-btn terminal-btn--primary"
            title={t('launchTerminalSessionTitle')}
            type="button"
          >
            {status === 'connecting' ? (
              <>
                <SpinnerIcon size={13} />
                <span>{t('startingEllipsis')}</span>
              </>
            ) : (
              <>
                <PlayIcon size={13} />
                <span>{t('launchLabel')}</span>
              </>
            )}
          </button>
        )}

        {onClose && (
          <button
            onClick={onClose}
            className="terminal-btn terminal-btn--ghost terminal-btn--icon-only"
            title={t('closeTerminalPaneTitle')}
            aria-label={t('closeTerminalPaneTitle')}
            type="button"
          >
            <CloseIcon size={11} />
          </button>
        )}
      </div>
    </header>
  );
};
