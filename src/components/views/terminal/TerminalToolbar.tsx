import React from 'react';
import { type TerminalAppearancePrefs } from '../../../lib/terminalAppearancePrefs';
import { useMessages } from '../../../lib/i18n';
import { codeTerminalMessages } from '../../../lib/i18n/messages/codeTerminal';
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
}) => {
  const { t } = useMessages(codeTerminalMessages);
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
