import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CornerDownLeft,
  Eraser,
  Play,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import {
  onRemoteNodeEvent,
  remoteTerminalKill,
  remoteTerminalResize,
  remoteTerminalStart,
  remoteTerminalWrite,
  type RemoteNodeEventEnvelope,
  type RemoteWorkspaceInfo,
} from '../../../lib/ipc/remote';
import {
  remoteTerminalAttach,
  remoteTerminalList,
} from '../../../lib/ipc/remoteTerminal';
import type { TranslateFn } from './remoteWorkspaceUtils';

const MAX_TERMINAL_OUTPUT_CHARS = 200 * 1024;
const DEFAULT_TERMINAL_COLS = 100;
const DEFAULT_TERMINAL_ROWS = 28;

type TerminalSessionStatus = 'idle' | 'starting' | 'running' | 'exited' | 'halted';

export interface RemoteTerminalPaneProps {
  nodeId: string;
  workspaces: RemoteWorkspaceInfo[];
  selectedWorkspaceId: string;
  estopActive?: boolean;
  estopReason?: string | null;
  t: TranslateFn;
}

function appendBoundedOutput(prev: string, chunk: string): string {
  const combined = prev + chunk;
  if (combined.length <= MAX_TERMINAL_OUTPUT_CHARS) {
    return combined;
  }
  return combined.slice(combined.length - MAX_TERMINAL_OUTPUT_CHARS);
}

function extractTerminalSessionId(payload: Record<string, unknown>): string | null {
  if (typeof payload.sessionId === 'string' && payload.sessionId.trim()) {
    return payload.sessionId.trim();
  }
  if (typeof payload.terminalId === 'string' && payload.terminalId.trim()) {
    return payload.terminalId.trim();
  }
  return null;
}

function extractErrorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}

export const RemoteTerminalPane: React.FC<RemoteTerminalPaneProps> = ({
  nodeId,
  workspaces,
  selectedWorkspaceId,
  estopActive = false,
  estopReason = null,
  t,
}) => {
  const [terminalWorkspaceId, setTerminalWorkspaceId] = useState<string>(() =>
    selectedWorkspaceId !== 'all' ? selectedWorkspaceId : (workspaces[0]?.id ?? '')
  );
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [status, setStatus] = useState<TerminalSessionStatus>(estopActive ? 'halted' : 'idle');
  const [output, setOutput] = useState<string>('');
  const [commandInput, setCommandInput] = useState<string>('');
  const [cwdLabel, setCwdLabel] = useState<string | null>(null);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);
  const [killing, setKilling] = useState<boolean>(false);

  const activeTerminalIdRef = useRef<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastSizeRef = useRef<{ cols: number; rows: number }>({
    cols: DEFAULT_TERMINAL_COLS,
    rows: DEFAULT_TERMINAL_ROWS,
  });
  const historyRef = useRef<string[]>([]);
  const historyIdxRef = useRef<number>(-1);

  activeTerminalIdRef.current = terminalId;

  useEffect(() => {
    if (selectedWorkspaceId !== 'all') {
      setTerminalWorkspaceId(selectedWorkspaceId);
    } else if (!terminalWorkspaceId && workspaces.length > 0) {
      setTerminalWorkspaceId(workspaces[0].id);
    }
  }, [selectedWorkspaceId, terminalWorkspaceId, workspaces]);

  useEffect(() => {
    setTerminalId(null);
    activeTerminalIdRef.current = null;
    setOutput('');
    setCwdLabel(null);
    setTerminalError(null);
    setStatus(estopActive ? 'halted' : 'idle');

    if (!nodeId.trim() || estopActive) return;
    let cancelled = false;

    void remoteTerminalList(nodeId)
      .then(async (listRes) => {
        if (cancelled || activeTerminalIdRef.current) return;
        const terminals = Array.isArray(listRes?.terminals) ? listRes.terminals : [];
        if (terminals.length === 0) return;
        const preferred =
          (terminalWorkspaceId
            ? terminals.find((term) => term.workspaceId === terminalWorkspaceId)
            : undefined) ?? terminals[0];
        if (!preferred?.sessionId) return;

        const attached = await remoteTerminalAttach(nodeId, preferred.sessionId);
        if (cancelled || activeTerminalIdRef.current || !attached?.ok) return;

        const resolvedId = attached.sessionId || preferred.sessionId;
        activeTerminalIdRef.current = resolvedId;
        setTerminalId(resolvedId);
        setStatus('running');
        setCwdLabel(attached.cwd ?? preferred.cwd ?? null);

        const initialText =
          typeof attached.replay === 'string' && attached.replay.length > 0
            ? attached.replay
            : Array.isArray(attached.snapshotLines) && attached.snapshotLines.length > 0
              ? attached.snapshotLines.join('\n')
              : '';
        if (initialText) {
          setOutput(appendBoundedOutput('', initialText));
        }
      })
      .catch((err) => {
        console.warn('[RemoteTerminalPane] Failed to list/attach remote terminal:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [estopActive, nodeId]);

  useEffect(() => {
    if (estopActive) {
      setTerminalId(null);
      activeTerminalIdRef.current = null;
      setStatus('halted');
    } else if (status === 'halted') {
      setStatus('idle');
    }
  }, [estopActive, status]);

  useEffect(() => {
    const el = viewportRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [output]);

  useEffect(() => {
    if (!nodeId.trim()) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    const handleEvent = (ev: RemoteNodeEventEnvelope) => {
      if (cancelled || ev.nodeId !== nodeId) return;
      const payload = ev.payload ?? {};

      if (ev.event === 'terminal.output') {
        const evTid = extractTerminalSessionId(payload);
        if (!activeTerminalIdRef.current || (evTid && evTid !== activeTerminalIdRef.current)) {
          return;
        }
        const chunk =
          typeof payload.data === 'string'
            ? payload.data
            : typeof payload.text === 'string'
              ? payload.text
              : '';
        if (chunk) {
          setOutput((prev) => appendBoundedOutput(prev, chunk));
        }
        return;
      }

      if (ev.event === 'terminal.cwd') {
        const evTid = extractTerminalSessionId(payload);
        if (!activeTerminalIdRef.current || (evTid && evTid !== activeTerminalIdRef.current)) {
          return;
        }
        if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
          setCwdLabel(payload.cwd.trim());
        }
        return;
      }

      if (ev.event === 'terminal.exit') {
        const evTid = extractTerminalSessionId(payload);
        if (!activeTerminalIdRef.current || (evTid && evTid !== activeTerminalIdRef.current)) {
          return;
        }
        activeTerminalIdRef.current = null;
        setTerminalId(null);
        const reason = typeof payload.reason === 'string' ? payload.reason : '';
        const exitCode = typeof payload.exitCode === 'number' ? payload.exitCode : null;
        setStatus(reason === 'estop_activated' ? 'halted' : 'exited');
        const exitMsg =
          exitCode !== null
            ? t('terminalExitCodeLine', { code: exitCode })
            : t('terminalExitLine', { reason: reason || 'exited' });
        setOutput((prev) => appendBoundedOutput(prev, `${prev && !prev.endsWith('\n') ? '\n' : ''}${exitMsg}\n`));
      }
    };

    void onRemoteNodeEvent(handleEvent)
      .then((unsub) => {
        if (cancelled) {
          unsub();
        } else {
          unlisten = unsub;
        }
      })
      .catch((err) => {
        console.warn('[RemoteTerminalPane] Failed to subscribe to terminal events:', err);
      });

    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [nodeId, t]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !terminalId || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const cols = Math.max(20, Math.min(500, Math.floor(rect.width / 7.5)));
      const rows = Math.max(8, Math.min(200, Math.floor(rect.height / 18)));
      if (cols === lastSizeRef.current.cols && rows === lastSizeRef.current.rows) return;
      lastSizeRef.current = { cols, rows };
      void remoteTerminalResize(nodeId, terminalId, cols, rows).catch((err) => {
        console.warn('[RemoteTerminalPane] Resize failed:', err);
      });
    });

    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [nodeId, terminalId]);

  const handleStart = useCallback(async () => {
    if (!nodeId.trim() || estopActive || status === 'starting' || terminalId) return;
    setTerminalError(null);
    setStatus('starting');
    try {
      const res = await remoteTerminalStart(nodeId, {
        ...(terminalWorkspaceId ? { workspaceId: terminalWorkspaceId } : {}),
        cols: lastSizeRef.current.cols,
        rows: lastSizeRef.current.rows,
      });
      const resolvedId = res.terminalId || res.sessionId;
      if (!resolvedId) {
        throw new Error(t('terminalErrorStart'));
      }
      activeTerminalIdRef.current = resolvedId;
      setTerminalId(resolvedId);
      setCwdLabel(res.cwd ?? null);
      setStatus('running');
      inputRef.current?.focus();
    } catch (err) {
      setStatus(estopActive ? 'halted' : 'idle');
      setTerminalError(extractErrorText(err, t('terminalErrorStart')));
    }
  }, [estopActive, nodeId, status, t, terminalId, terminalWorkspaceId]);

  const handleSendCommand = useCallback(
    async (event?: React.FormEvent) => {
      event?.preventDefault();
      if (!terminalId || estopActive || sending) return;
      const raw = commandInput;
      setTerminalError(null);
      setSending(true);
      try {
        await remoteTerminalWrite(nodeId, terminalId, `${raw}\n`);
        if (raw.trim()) {
          historyRef.current = [raw, ...historyRef.current.slice(0, 49)];
        }
        historyIdxRef.current = -1;
        setCommandInput('');
      } catch (err) {
        setTerminalError(extractErrorText(err, t('terminalErrorWrite')));
      } finally {
        setSending(false);
      }
    },
    [commandInput, estopActive, nodeId, sending, t, terminalId]
  );

  const handleInterrupt = useCallback(async () => {
    if (!terminalId || estopActive) return;
    setTerminalError(null);
    try {
      await remoteTerminalWrite(nodeId, terminalId, '\x03');
    } catch (err) {
      setTerminalError(extractErrorText(err, t('terminalErrorWrite')));
    }
  }, [estopActive, nodeId, t, terminalId]);

  const handleKill = useCallback(async () => {
    if (!terminalId || killing) return;
    const targetId = terminalId;
    setTerminalError(null);
    setKilling(true);
    try {
      await remoteTerminalKill(nodeId, targetId);
      if (activeTerminalIdRef.current === targetId) {
        activeTerminalIdRef.current = null;
        setTerminalId(null);
        setStatus('exited');
      }
    } catch (err) {
      setTerminalError(extractErrorText(err, t('terminalErrorKill')));
    } finally {
      setKilling(false);
    }
  }, [killing, nodeId, t, terminalId]);

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowUp') {
      const history = historyRef.current;
      if (history.length === 0) return;
      event.preventDefault();
      const nextIdx = Math.min(history.length - 1, historyIdxRef.current + 1);
      historyIdxRef.current = nextIdx;
      setCommandInput(history[nextIdx]);
    } else if (event.key === 'ArrowDown') {
      const history = historyRef.current;
      if (historyIdxRef.current <= 0) {
        historyIdxRef.current = -1;
        setCommandInput('');
        return;
      }
      event.preventDefault();
      const nextIdx = historyIdxRef.current - 1;
      historyIdxRef.current = nextIdx;
      setCommandInput(history[nextIdx]);
    }
  };

  const statusLabel =
    status === 'running'
      ? t('terminalStatusRunning')
      : status === 'starting'
        ? t('terminalStartingButton')
        : status === 'halted'
          ? t('terminalStatusHalted')
          : status === 'exited'
            ? t('terminalStatusExited')
            : t('terminalStatusIdle');

  return (
    <div data-testid="remote-terminal-pane" className="remote-ws__pane remote-ws__terminal-pane">
      <div className="remote-ws__terminal-bar">
        <div className="remote-ws__terminal-bar-lead">
          <span className="remote-ws__terminal-title">
            <Terminal size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('terminalTitle')}</span>
          </span>

          <span
            data-testid="remote-terminal-status-badge"
            data-status={status}
            className="remote-ws__terminal-status"
          >
            {statusLabel}
          </span>

          {cwdLabel && (
            <span className="remote-ws__terminal-cwd remote-ws__truncate" title={cwdLabel}>
              {cwdLabel}
            </span>
          )}
        </div>

        <div className="remote-ws__terminal-bar-actions">
          {workspaces.length > 0 && (
            <div
              role="group"
              aria-label={t('terminalWorkspaceLabel')}
              className="remote-ws__terminal-ws-pills"
            >
              {workspaces.map((ws) => {
                const selected = terminalWorkspaceId === ws.id;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    disabled={Boolean(terminalId)}
                    aria-pressed={selected}
                    onClick={() => setTerminalWorkspaceId(ws.id)}
                    data-testid={`remote-terminal-ws-${ws.id}`}
                    className={
                      selected
                        ? 'remote-ws__option-btn is-active'
                        : 'remote-ws__option-btn'
                    }
                  >
                    <span className="remote-ws__truncate">{ws.displayName || ws.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          {!terminalId ? (
            <button
              type="button"
              disabled={!nodeId.trim() || estopActive || status === 'starting'}
              onClick={() => void handleStart()}
              data-testid="remote-terminal-start-btn"
              className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--primary"
            >
              <Play size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{status === 'starting' ? t('terminalStartingButton') : t('terminalStartButton')}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={estopActive}
                onClick={() => void handleInterrupt()}
                data-testid="remote-terminal-interrupt-btn"
                aria-label={t('terminalInterruptAria')}
                title={t('terminalInterruptAria')}
                className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
              >
                <Ban size={12} strokeWidth={1.6} aria-hidden="true" />
                <span>{t('terminalInterruptButton')}</span>
              </button>

              <button
                type="button"
                disabled={killing}
                onClick={() => void handleKill()}
                data-testid="remote-terminal-kill-btn"
                className="remote-ws__chrome-btn remote-ws__chrome-btn--compact remote-ws__terminal-kill-btn"
              >
                <Square size={11} fill="currentColor" aria-hidden="true" />
                <span>{t('terminalKillButton')}</span>
              </button>
            </>
          )}

          <button
            type="button"
            disabled={!output}
            onClick={() => setOutput('')}
            data-testid="remote-terminal-clear-btn"
            className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
          >
            <Eraser size={12} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('terminalClearButton')}</span>
          </button>
        </div>
      </div>

      {estopActive && (
        <div
          role="alert"
          data-testid="remote-terminal-estop-banner"
          className="remote-ws__alert remote-ws__alert--error"
        >
          <div className="remote-ws__alert-content">
            <AlertTriangle size={14} strokeWidth={1.7} aria-hidden="true" className="remote-ws__alert-icon" />
            <div className="remote-ws__alert-copy">
              <div className="remote-ws__alert-title">{t('terminalEstopBanner')}</div>
              {estopReason && <div className="remote-ws__alert-desc">{estopReason}</div>}
            </div>
          </div>
        </div>
      )}

      {terminalError && (
        <div
          role="alert"
          data-testid="remote-terminal-error"
          className="remote-ws__alert remote-ws__alert--warning"
        >
          <span className="remote-ws__alert-message">{terminalError}</span>
          <button
            type="button"
            onClick={() => setTerminalError(null)}
            className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
            aria-label={t('dismissError')}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      <div ref={viewportRef} className="remote-ws__terminal-viewport scroll-quiet">
        {output ? (
          <pre data-testid="remote-terminal-output" className="remote-ws__terminal-output">
            {output}
          </pre>
        ) : (
          <div data-testid="remote-terminal-output" className="remote-ws__terminal-placeholder">
            {t('terminalEmptyHint')}
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => void handleSendCommand(e)}
        className="remote-ws__terminal-input-bar"
      >
        <span className="remote-ws__terminal-prompt" aria-hidden="true">
          $
        </span>
        <input
          ref={inputRef}
          type="text"
          value={commandInput}
          disabled={!terminalId || estopActive || sending}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={t('terminalInputPlaceholder')}
          aria-label={t('terminalInputPlaceholder')}
          data-testid="remote-terminal-input"
          className="remote-ws__terminal-input"
        />
        <button
          type="submit"
          disabled={!terminalId || estopActive || sending}
          data-testid="remote-terminal-send-btn"
          className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--primary"
        >
          <CornerDownLeft size={12} strokeWidth={1.8} aria-hidden="true" />
          <span>{t('terminalSendButton')}</span>
        </button>
      </form>
    </div>
  );
};
