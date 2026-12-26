import React, { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  onRemoteNodeEvent,
  remoteTerminalKill,
  remoteTerminalResize,
  remoteTerminalStart,
  remoteTerminalWrite,
  type RemoteNodeEventEnvelope,
} from '../../../lib/ipc/remote';

export interface RemoteXtermSurfaceProps {
  sessionId: string;
  nodeId: string;
  workspaceId: string | null;
  isFocused?: boolean;
  onStatusChange?: (status: 'idle' | 'connecting' | 'running' | 'exited' | 'terminated') => void;
}

function readCssColor(varName: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  return val || fallback;
}

/**
 * Interactive xterm.js terminal surface attached to a paired Remote Node PTY
 * over `kite-remote/v1` RPCs (`terminal.start/write/resize/kill` + `terminal.output`).
 * Mounted directly inside `DockTerminalView` whenever the active dock host is remote.
 */
export const RemoteXtermSurface: React.FC<RemoteXtermSurfaceProps> = ({
  sessionId,
  nodeId,
  workspaceId,
  isFocused = true,
  onStatusChange,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const remoteTerminalIdRef = useRef<string | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  useEffect(() => {
    if (isFocused) {
      termRef.current?.focus();
    }
  }, [isFocused]);

  useEffect(() => {
    const container = hostRef.current;
    const trimmedNodeId = nodeId.trim();
    if (!container || !trimmedNodeId) return undefined;

    let disposed = false;
    const term = new XTerm({
      cursorBlink: true,
      fontSize: 12.5,
      lineHeight: 1.32,
      fontFamily: "var(--font-mono, ui-monospace, 'Cascadia Code', monospace)",
      scrollback: 4000,
      theme: {
        background: readCssColor('--terminal-canvas', '#0d1016'),
        foreground: readCssColor('--text-primary', '#e5e7eb'),
        cursor: readCssColor('--accent', '#60a5fa'),
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    termRef.current = term;
    fitRef.current = fitAddon;

    const safeFit = () => {
      if (disposed) return { cols: 80, rows: 24 };
      try {
        fitAddon.fit();
      } catch {
        // Container may be hidden during dock transition; retain last dimensions.
      }
      const cols = Math.max(20, term.cols || 80);
      const rows = Math.max(6, term.rows || 24);
      if (remoteTerminalIdRef.current) {
        void remoteTerminalResize(trimmedNodeId, remoteTerminalIdRef.current, cols, rows).catch(
          () => {}
        );
      }
      return { cols, rows };
    };

    const startRemotePty = async () => {
      onStatusChangeRef.current?.('connecting');
      const { cols, rows } = safeFit();
      try {
        const started = await remoteTerminalStart(trimmedNodeId, {
          workspaceId: workspaceId?.trim() || undefined,
          cols,
          rows,
        });
        if (disposed) {
          if (started?.terminalId) {
            void remoteTerminalKill(trimmedNodeId, started.terminalId).catch(() => {});
          }
          return;
        }
        const tid = started?.terminalId?.trim() || null;
        remoteTerminalIdRef.current = tid;
        if (tid) {
          onStatusChangeRef.current?.('running');
          if (isFocused) term.focus();
        } else {
          onStatusChangeRef.current?.('idle');
          term.writeln('\x1b[31mFailed to start remote terminal session.\x1b[0m');
        }
      } catch (err) {
        if (!disposed) {
          onStatusChangeRef.current?.('exited');
          const msg = err instanceof Error ? err.message : String(err || 'Remote terminal error');
          term.writeln(`\x1b[31mRemote terminal error: ${msg}\x1b[0m`);
        }
      }
    };

    const inputDisposable = term.onData((data) => {
      const tid = remoteTerminalIdRef.current;
      if (!tid || disposed) return;
      void remoteTerminalWrite(trimmedNodeId, tid, data).catch(() => {});
    });

    let unlistenRemote: (() => void) | null = null;
    void Promise.resolve(
      onRemoteNodeEvent((envelope: RemoteNodeEventEnvelope) => {
        if (disposed || envelope.nodeId !== trimmedNodeId) return;
        const payload = (envelope.payload ?? {}) as Record<string, unknown>;
        const eventTid =
          (typeof payload.terminalId === 'string' && payload.terminalId.trim()) ||
          (typeof payload.sessionId === 'string' && payload.sessionId.trim()) ||
          null;
        if (!eventTid || eventTid !== remoteTerminalIdRef.current) return;

        if (envelope.event === 'terminal.output' || envelope.event === 'terminal.data') {
          const chunk =
            typeof payload.data === 'string'
              ? payload.data
              : typeof payload.chunk === 'string'
                ? payload.chunk
                : '';
          if (chunk) term.write(chunk);
        } else if (envelope.event === 'terminal.exit' || envelope.event === 'terminal.closed') {
          onStatusChangeRef.current?.('exited');
          remoteTerminalIdRef.current = null;
          const code = typeof payload.exitCode === 'number' ? payload.exitCode : null;
          term.writeln(
            code !== null
              ? `\r\n\x1b[90m[Remote process exited with code ${code}]\x1b[0m`
              : '\r\n\x1b[90m[Remote process exited]\x1b[0m'
          );
        }
      })
    ).then((unsub) => {
      if (disposed) unsub?.();
      else unlistenRemote = unsub ?? null;
    });

    const onTerminalCommand = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; command?: string }>).detail;
      if (!detail || (detail.sessionId && detail.sessionId !== sessionId)) return;
      if (detail.command === 'clear') {
        term.clear();
      } else if (detail.command === 'refresh') {
        safeFit();
      } else if (detail.command === 'interrupt') {
        if (remoteTerminalIdRef.current) {
          void remoteTerminalWrite(trimmedNodeId, remoteTerminalIdRef.current, '\x03').catch(
            () => {}
          );
        }
      } else if (detail.command === 'restart') {
        const prevTid = remoteTerminalIdRef.current;
        remoteTerminalIdRef.current = null;
        if (prevTid) {
          void remoteTerminalKill(trimmedNodeId, prevTid).catch(() => {});
        }
        term.reset();
        void startRemotePty();
      } else if (detail.command === 'font-larger') {
        const next = Math.min(20, (term.options.fontSize ?? 12.5) + 1);
        term.options.fontSize = next;
        safeFit();
      } else if (detail.command === 'font-smaller') {
        const next = Math.max(9, (term.options.fontSize ?? 12.5) - 1);
        term.options.fontSize = next;
        safeFit();
      }
    };
    window.addEventListener('kite:terminal-command', onTerminalCommand);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => safeFit());
      resizeObserver.observe(container);
    }

    void startRemotePty();

    return () => {
      disposed = true;
      window.removeEventListener('kite:terminal-command', onTerminalCommand);
      resizeObserver?.disconnect();
      unlistenRemote?.();
      inputDisposable.dispose();
      const tid = remoteTerminalIdRef.current;
      remoteTerminalIdRef.current = null;
      if (tid) {
        void remoteTerminalKill(trimmedNodeId, tid).catch(() => {});
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [nodeId, workspaceId, sessionId]);

  return (
    <div
      ref={hostRef}
      className="remote-xterm-surface"
      data-testid="remote-xterm-surface"
      data-remote-node-id={nodeId}
    />
  );
};
