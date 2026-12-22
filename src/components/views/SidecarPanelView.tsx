import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserCostSummaryView } from '../../types';
import { isTauriEnvironment } from '../../lib/ipc/core';
import { openFileInCenterWorkbench } from '../../lib/filePreviewNav';
import {
  buildSidecarThemeCssVariables,
  fileUriToLocalPath,
  getThreadNativeSwarmInfo,
  isNativeSwarmSidecar,
  openNativeSwarmConversation,
} from '../../lib/ipc/nativeSwarm';
import {
  getAndroidCostMetrics,
  getAndroidQaState,
  isAndroidPluginSidecar,
  resumeAndroidQa,
  takeoverAndroidQa,
  type AndroidQaSessionSnapshot,
  type AndroidQaStateResponse,
} from '../../lib/ipc/androidQa';
import {
  fetchSidecarLogs,
  listUiSidecars,
  runSidecarAction,
  type SidecarStateKind,
  type SidecarStatusSnapshot,
} from '../../lib/ipc/pluginRuntime';
import { HandIcon, PlayIcon, RotateCcwIcon, RotateCwIcon, TriangleAlertIcon } from './browser/browserIcons';
import { BrowserCostStrip } from './browser/BrowserCostStrip';
import { PuzzleIcon, XIcon } from './plugins/pluginIcons';
import { useMessages } from '../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../lib/i18n/messages/browserMarketplacePanels';
import './browser/browser-v2.css';
import './sidecar-panel.css';

const STARTING_POLL_MS = 1500;
const RUNNING_POLL_MS = 5000;

export interface SidecarPanelViewProps {
  sidecarId: string;
  viewPath?: string;
  title?: string;
  workspaceId?: string | null;
  isResizing?: boolean;
  selectedThreadId?: string | null;
  onOpenFileInEditor?: (filePath: string) => void;
}

type NormalizedDotState = 'running' | 'starting' | 'stopped' | 'crashed';

const DOT_STATE_KEYS: Record<NormalizedDotState, BrowserMarketplacePanelsMessageKey> = {
  running: 'sidecarStateRunning',
  starting: 'sidecarStateStarting',
  stopped: 'sidecarStateStopped',
  crashed: 'sidecarStateCrashed',
};

function normalizeDotState(state: SidecarStateKind | null | undefined, hasError: boolean): NormalizedDotState {
  if (state === 'running') return 'running';
  if (state === 'starting') return 'starting';
  if (state === 'crashed' || state === 'unhealthy' || (hasError && !state)) return 'crashed';
  return 'stopped';
}

function matchesSidecarSnapshot(snap: SidecarStatusSnapshot, targetId: string): boolean {
  const lower = targetId.trim().toLowerCase();
  return (
    snap.namespacedId.toLowerCase() === lower ||
    snap.sidecarId.toLowerCase() === lower
  );
}

const PlayGlyph: React.FC = () => (
  <svg width={12} height={12} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <polygon points="6 4 20 12 6 20 6 4" />
  </svg>
);

const StopGlyph: React.FC = () => (
  <svg width={12} height={12} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="1.5" />
  </svg>
);

const LogsGlyph: React.FC = () => (
  <svg
    width={12}
    height={12}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="4 17 10 11 4 5" />
    <line x1="12" y1="19" x2="20" y2="19" />
  </svg>
);

export const SidecarPanelView: React.FC<SidecarPanelViewProps> = ({
  sidecarId,
  viewPath,
  title,
  workspaceId = null,
  isResizing = false,
  selectedThreadId = null,
  onOpenFileInEditor,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [snapshot, setSnapshot] = useState<SidecarStatusSnapshot | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'open' | 'start' | 'stop' | 'restart' | null>('open');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [androidSessions, setAndroidSessions] = useState<AndroidQaSessionSnapshot[]>([]);
  const [androidControlBusy, setAndroidControlBusy] = useState(false);
  const [androidCostSummary, setAndroidCostSummary] = useState<BrowserCostSummaryView | null>(null);
  const [costStripOpen, setCostStripOpen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const snapshotRef = useRef<SidecarStatusSnapshot | null>(null);
  snapshotRef.current = snapshot;
  const selectedThreadIdRef = useRef<string | null>(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;
  const workspaceIdRef = useRef<string | null>(workspaceId);
  workspaceIdRef.current = workspaceId;
  const onOpenFileInEditorRef = useRef(onOpenFileInEditor);
  onOpenFileInEditorRef.current = onOpenFileInEditor;
  const nativeConversationIdRef = useRef<string | null>(null);
  const hasResolvedNativeConvRef = useRef(false);
  const isAndroidSidecar = isAndroidPluginSidecar(sidecarId);
  const isNativeSwarm = isNativeSwarmSidecar(sidecarId);

  const postThemeToIframe = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: 'theme-change',
        payload: { cssVariables: buildSidecarThemeCssVariables() },
      },
      '*',
    );
  }, []);

  const postConversationToIframe = useCallback(
    (conversationId: string | null) => {
      if (!isNativeSwarm) return;
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      win.postMessage(
        {
          type: 'conversation-change',
          payload: { conversationId },
        },
        '*',
      );
    },
    [isNativeSwarm],
  );

  const refreshNativeSwarmInfo = useCallback(async () => {
    if (!isNativeSwarm) return;
    const tid = selectedThreadIdRef.current?.trim() || null;
    if (!tid) {
      hasResolvedNativeConvRef.current = true;
      if (nativeConversationIdRef.current !== null) {
        nativeConversationIdRef.current = null;
        postConversationToIframe(null);
      }
      return;
    }
    try {
      const info = await getThreadNativeSwarmInfo(tid);
      if ((selectedThreadIdRef.current?.trim() || null) !== tid) return;
      const nextId = info?.ok ? (info.providerSessionId ?? null) : null;
      const changed =
        !hasResolvedNativeConvRef.current || nativeConversationIdRef.current !== nextId;
      hasResolvedNativeConvRef.current = true;
      nativeConversationIdRef.current = nextId;
      if (changed) {
        postConversationToIframe(nextId);
      }
    } catch (err) {
      console.warn('[SidecarPanelView] Failed to resolve thread native swarm info:', err);
    }
  }, [isNativeSwarm, postConversationToIframe]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleThemeChanged = () => {
      postThemeToIframe();
    };
    window.addEventListener('kite:theme-changed', handleThemeChanged);
    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      observer = new MutationObserver(() => {
        postThemeToIframe();
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'style'],
      });
    }
    return () => {
      window.removeEventListener('kite:theme-changed', handleThemeChanged);
      observer?.disconnect();
    };
  }, [postThemeToIframe]);

  useEffect(() => {
    if (!isNativeSwarm) {
      nativeConversationIdRef.current = null;
      hasResolvedNativeConvRef.current = false;
      return;
    }
    hasResolvedNativeConvRef.current = false;
    void refreshNativeSwarmInfo();

    const onThreadsChanged = () => {
      void refreshNativeSwarmInfo();
    };
    window.addEventListener('kite:threads-changed', onThreadsChanged);

    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    if (isTauriEnvironment()) {
      const events = [
        'chat-swarm-event',
        'chat-thread-event',
        'chat-turn-event',
        'kite:thread-settled',
      ] as const;
      for (const eventName of events) {
        void listen<{ threadId?: string }>(eventName, (ev) => {
          if (cancelled) return;
          const eventThreadId = ev.payload?.threadId;
          if (eventThreadId && eventThreadId !== selectedThreadIdRef.current) return;
          void refreshNativeSwarmInfo();
        })
          .then((stop) => {
            if (cancelled) stop();
            else unlisteners.push(stop);
          })
          .catch((err) => {
            if (!cancelled) {
              console.warn(`[SidecarPanelView] Failed subscribing to ${eventName}:`, err);
            }
          });
      }
    }

    return () => {
      cancelled = true;
      window.removeEventListener('kite:threads-changed', onThreadsChanged);
      for (const stop of unlisteners) stop();
    };
  }, [isNativeSwarm, selectedThreadId, refreshNativeSwarmInfo]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleIframeMessage = (event: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (!iframeWin || event.source !== iframeWin) return;
      const proxyUrl = snapshotRef.current?.proxyUrl;
      if (proxyUrl && event.origin) {
        try {
          if (event.origin !== new URL(proxyUrl).origin) return;
        } catch {
          return;
        }
      }
      const data = event.data as
        | { type?: string; payload?: Record<string, unknown> }
        | null
        | undefined;
      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'sidecar-preload-ready') {
        postThemeToIframe();
        if (isNativeSwarm && hasResolvedNativeConvRef.current) {
          postConversationToIframe(nativeConversationIdRef.current);
        }
        return;
      }

      if (data.type === 'toggle-conversation') {
        const conversationId =
          typeof data.payload?.conversationId === 'string'
            ? data.payload.conversationId.trim()
            : '';
        if (!conversationId) return;
        void openNativeSwarmConversation({
          conversationId,
          parentThreadId: selectedThreadIdRef.current ?? null,
          workspaceId: workspaceIdRef.current ?? null,
        })
          .then((res) => {
            if (res?.ok && res.threadId) {
              window.dispatchEvent(
                new CustomEvent('kite:select-thread', {
                  detail: { threadId: res.threadId },
                }),
              );
            } else if (res && !res.ok && res.error) {
              console.warn('[SidecarPanelView] Failed to open native swarm conversation:', res.error);
            }
          })
          .catch((err) => {
            console.warn('[SidecarPanelView] openNativeSwarmConversation failed:', err);
          });
        return;
      }

      if (data.type === 'toggle-aux-pane') {
        if (
          data.payload?.tabType === 'fileView' &&
          typeof data.payload?.uri === 'string'
        ) {
          const localPath = fileUriToLocalPath(data.payload.uri);
          if (!localPath) {
            console.warn('[SidecarPanelView] Rejected invalid file URI from sidecar:', data.payload.uri);
            return;
          }
          if (onOpenFileInEditorRef.current) {
            onOpenFileInEditorRef.current(localPath);
          } else {
            openFileInCenterWorkbench({
              path: localPath,
              workspaceId: workspaceIdRef.current ?? null,
              preview: true,
            });
          }
        }
      }
    };

    window.addEventListener('message', handleIframeMessage);
    return () => window.removeEventListener('message', handleIframeMessage);
  }, [isNativeSwarm, postThemeToIframe, postConversationToIframe]);

  const handleIframeLoad = useCallback(() => {
    postThemeToIframe();
    if (isNativeSwarm && hasResolvedNativeConvRef.current) {
      postConversationToIframe(nativeConversationIdRef.current);
    }
  }, [isNativeSwarm, postThemeToIframe, postConversationToIframe]);

  const refreshAndroidCost = useCallback(async () => {
    if (!isAndroidSidecar || !isTauriEnvironment()) return;
    try {
      const next = await getAndroidCostMetrics({ limit: 10 });
      if (next && next.ok !== false && next.lifetime) {
        setAndroidCostSummary(next);
      }
    } catch (err) {
      console.warn('[SidecarPanelView] Failed to load Android cost metrics:', err);
    }
  }, [isAndroidSidecar]);

  useEffect(() => {
    if (!isAndroidSidecar || !isTauriEnvironment()) {
      setAndroidSessions([]);
      setAndroidCostSummary(null);
      return;
    }

    let cancelled = false;
    let unlisten: (() => void) | null = null;

    const applyState = (payload: Partial<AndroidQaStateResponse> | null | undefined) => {
      if (cancelled || !payload) return;
      const list = Array.isArray(payload.sessions) ? payload.sessions : [];
      setAndroidSessions(list);
      const pausedCount =
        typeof payload.pausedCount === 'number'
          ? payload.pausedCount
          : list.filter((s) => s.pausedForAuth).length;
      const activeCount =
        typeof payload.activeCount === 'number'
          ? payload.activeCount
          : list.filter((s) => s.agentActive && !s.takeoverRequested && !s.pausedForAuth).length;
      window.dispatchEvent(
        new CustomEvent('kite:android-attention-count', {
          detail: { activeCount, pausedCount },
        })
      );
    };

    void getAndroidQaState()
      .then((res) => applyState(res))
      .catch((err) => {
        if (!cancelled) {
          console.warn('[SidecarPanelView] Failed to load Android QA state:', err);
        }
      });

    void refreshAndroidCost();

    void listen<AndroidQaStateResponse>('android:session-updated', (event) => {
      applyState(event.payload);
      void refreshAndroidCost();
    })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('[SidecarPanelView] Failed subscribing to android:session-updated:', err);
        }
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isAndroidSidecar, refreshAndroidCost]);

  const handleAndroidTakeover = useCallback(async (serial?: string | null) => {
    if (androidControlBusy) return;
    setAndroidControlBusy(true);
    setActionError(null);
    try {
      const res = await takeoverAndroidQa(serial);
      if (res && Array.isArray(res.sessions)) {
        setAndroidSessions(res.sessions);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[SidecarPanelView] Failed to take over Android QA session:', err);
      setActionError(message);
    } finally {
      setAndroidControlBusy(false);
    }
  }, [androidControlBusy]);

  const handleAndroidResume = useCallback(async (serial?: string | null) => {
    if (androidControlBusy) return;
    setAndroidControlBusy(true);
    setActionError(null);
    try {
      const res = await resumeAndroidQa(serial);
      if (res && Array.isArray(res.sessions)) {
        setAndroidSessions(res.sessions);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[SidecarPanelView] Failed to resume Android QA session:', err);
      setActionError(message);
    } finally {
      setAndroidControlBusy(false);
    }
  }, [androidControlBusy]);

  const loadLogs = useCallback(
    async (targetId: string) => {
      setLogsLoading(true);
      setLogsError(null);
      try {
        const lines = await fetchSidecarLogs(targetId, 200);
        setLogs(lines);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn('[SidecarPanelView] Failed to fetch sidecar logs:', err);
        setLogsError(message);
      } finally {
        setLogsLoading(false);
      }
    },
    [],
  );

  const executeAction = useCallback(
    async (action: 'open' | 'start' | 'stop' | 'restart') => {
      setBusyAction(action);
      setActionError(null);
      try {
        const next = await runSidecarAction(
          sidecarId,
          action,
          action === 'stop'
            ? { workspaceId }
            : { viewPath, workspaceId },
        );
        setSnapshot(next);
        if (action === 'restart') {
          setReloadNonce((n) => n + 1);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[SidecarPanelView] Action '${action}' failed for ${sidecarId}:`, err);
        setActionError(message);
      } finally {
        setBusyAction(null);
      }
    },
    [sidecarId, viewPath, workspaceId],
  );

  // Open sidecar on mount or target change
  useEffect(() => {
    let cancelled = false;
    setSnapshot(null);
    setActionError(null);
    setLogs([]);
    setLogsError(null);
    setBusyAction('open');

    void runSidecarAction(sidecarId, 'open', { viewPath, workspaceId })
      .then((next) => {
        if (cancelled) return;
        setSnapshot(next);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[SidecarPanelView] Failed to open sidecar ${sidecarId}:`, err);
        setActionError(message);
      })
      .finally(() => {
        if (!cancelled) setBusyAction(null);
      });

    return () => {
      cancelled = true;
    };
  }, [sidecarId, viewPath, workspaceId]);

  const currentState = snapshot?.state ?? null;

  // Poll status cleanly every 1500ms while starting, or 5000ms refresh while running
  useEffect(() => {
    if (currentState !== 'starting' && currentState !== 'running') {
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;
    const delayMs = currentState === 'starting' ? STARTING_POLL_MS : RUNNING_POLL_MS;

    const scheduleNext = () => {
      if (cancelled) return;
      timerId = window.setTimeout(() => {
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async () => {
      if (cancelled) return;
      try {
        const items = await listUiSidecars(workspaceId);
        if (cancelled) return;
        const match = items.find((item) => matchesSidecarSnapshot(item, sidecarId));

        if (match) {
          const prev = snapshotRef.current;
          if (
            currentState === 'starting' &&
            match.state === 'running' &&
            viewPath &&
            viewPath !== '/'
          ) {
            const opened = await runSidecarAction(sidecarId, 'open', { viewPath, workspaceId });
            if (!cancelled) setSnapshot(opened);
          } else {
            setSnapshot((prevSnap) => {
              if (
                prevSnap &&
                prevSnap.entryUrl &&
                match.state === 'running' &&
                prevSnap.proxyUrl &&
                match.proxyUrl === prevSnap.proxyUrl &&
                viewPath &&
                viewPath !== '/'
              ) {
                return { ...match, entryUrl: prevSnap.entryUrl };
              }
              return match;
            });
          }

          if (!cancelled && (match.state === 'starting' || match.state === 'running')) {
            if (logsOpen) {
              void loadLogs(sidecarId);
            }
            if (match.state === currentState) {
              scheduleNext();
            }
          }
          void prev;
          return;
        }

        // Fallback when listUiSidecars has no match during startup (e.g. initial registration race)
        if (currentState === 'starting') {
          const refreshed = await runSidecarAction(sidecarId, 'open', { viewPath, workspaceId });
          if (cancelled) return;
          setSnapshot(refreshed);
          if (refreshed.state === 'starting') {
            scheduleNext();
          }
          return;
        }
      } catch (err) {
        if (!cancelled) {
          console.warn(`[SidecarPanelView] Status poll failed for ${sidecarId}:`, err);
        }
      }
      scheduleNext();
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [currentState, sidecarId, viewPath, workspaceId, logsOpen, loadLogs]);

  const handleToggleLogs = useCallback(() => {
    setLogsOpen((prev) => {
      const next = !prev;
      if (next) {
        void loadLogs(sidecarId);
      }
      return next;
    });
  }, [loadLogs, sidecarId]);

  const handleReloadIframe = useCallback(() => {
    setReloadNonce((n) => n + 1);
    if (iframeRef.current && snapshot?.entryUrl) {
      try {
        iframeRef.current.src = snapshot.entryUrl;
      } catch (err) {
        console.warn('[SidecarPanelView] Failed to reload iframe src:', err);
      }
    }
  }, [snapshot?.entryUrl]);

  const effectiveError = actionError || snapshot?.lastError || null;
  const dotState = normalizeDotState(snapshot?.state, Boolean(actionError));
  const dotStateLabel = t(DOT_STATE_KEYS[dotState]);
  const resolvedTitle =
    title?.trim() ||
    snapshot?.views[0]?.title?.trim() ||
    snapshot?.displayName?.trim() ||
    sidecarId;
  const isActive =
    snapshot?.state === 'running' ||
    snapshot?.state === 'starting' ||
    snapshot?.state === 'unhealthy';
  const isReadyFrame = snapshot?.state === 'running' && Boolean(snapshot.entryUrl);
  const pausedSession = isAndroidSidecar
    ? androidSessions.find((s) => s.pausedForAuth) ?? null
    : null;
  const takeoverSession = isAndroidSidecar
    ? androidSessions.find((s) => s.takeoverRequested) ?? null
    : null;
  const drivingSession = isAndroidSidecar
    ? androidSessions.find((s) => s.agentActive && !s.takeoverRequested && !s.pausedForAuth) ?? null
    : null;
  const hasAndroidCostData = Boolean(
    androidCostSummary &&
      (androidCostSummary.session.actionCount > 0 || androidCostSummary.lifetime.actionCount > 0)
  );

  return (
    <section
      className="sidecar-panel"
      aria-label={resolvedTitle}
      data-testid="sidecar-panel-view"
      data-sidecar-id={sidecarId}
    >
      <header className="sidecar-panel__toolbar" role="toolbar" aria-label={t('sidecarToolbarAria')}>
        <span
          className={`sidecar-status-dot sidecar-status-dot--${dotState}`}
          data-testid="sidecar-status-dot"
          data-state={dotState}
          title={t('sidecarStatusTitle', { state: dotStateLabel })}
        />
        <span className="sidecar-panel__title" title={`${resolvedTitle} (${sidecarId})`}>
          {resolvedTitle}
        </span>
        <span className="sidecar-panel__state-label" data-testid="sidecar-state-label">
          {dotStateLabel}
        </span>

        <div className="sidecar-panel__actions">
          {drivingSession && (
            <button
              type="button"
              className="sidecar-panel__pill sidecar-panel__pill--stop"
              data-testid="sidecar-android-takeover-btn"
              title={t('sidecarAndroidStopTitle', { serial: drivingSession.deviceSerial })}
              disabled={androidControlBusy}
              onClick={() => void handleAndroidTakeover(drivingSession.deviceSerial)}
            >
              <HandIcon size={11} />
              <span>{t('sidecarStop')}</span>
            </button>
          )}

          {(pausedSession || takeoverSession) && (
            <button
              type="button"
              className="sidecar-panel__pill sidecar-panel__pill--resume"
              data-testid="sidecar-android-resume-btn"
              title={t('sidecarAndroidResumeTitle')}
              disabled={androidControlBusy}
              onClick={() =>
                void handleAndroidResume((pausedSession ?? takeoverSession)?.deviceSerial)
              }
            >
              <PlayIcon size={11} />
              <span>{t('sidecarResume')}</span>
            </button>
          )}

          {isAndroidSidecar && (
            <button
              type="button"
              className={`sidecar-panel__icon-btn${costStripOpen ? ' sidecar-panel__icon-btn--active' : ''}${hasAndroidCostData ? ' sidecar-panel__icon-btn--has-data' : ''}`}
              data-testid="sidecar-android-cost-btn"
              aria-label={t('sidecarAndroidCostAria')}
              aria-pressed={costStripOpen}
              title={t('sidecarAndroidCostTitle')}
              onClick={() => {
                setCostStripOpen((v) => !v);
                void refreshAndroidCost();
              }}
            >
              <span>{t('sidecarCostLabel')}</span>
            </button>
          )}

          <button
            type="button"
            className="sidecar-panel__icon-btn"
            aria-label={t('sidecarReloadPanel')}
            title={t('sidecarReloadPanel')}
            disabled={!isReadyFrame || busyAction !== null}
            onClick={handleReloadIframe}
          >
            <RotateCcwIcon size={12} />
          </button>

          <button
            type="button"
            className="sidecar-panel__icon-btn"
            aria-label={t('sidecarRestart')}
            title={t('sidecarRestart')}
            disabled={busyAction !== null}
            onClick={() => void executeAction('restart')}
          >
            <RotateCwIcon size={12} />
          </button>

          <button
            type="button"
            className="sidecar-panel__icon-btn"
            aria-label={isActive ? t('sidecarStopSidecar') : t('sidecarStartSidecar')}
            title={isActive ? t('sidecarStopSidecar') : t('sidecarStartSidecar')}
            disabled={busyAction !== null}
            onClick={() => void executeAction(isActive ? 'stop' : 'start')}
          >
            {isActive ? <StopGlyph /> : <PlayGlyph />}
            <span>{isActive ? t('sidecarStop') : t('sidecarStart')}</span>
          </button>

          <button
            type="button"
            className="sidecar-panel__icon-btn"
            aria-label={t('sidecarToggleLogsAria')}
            aria-pressed={logsOpen}
            aria-expanded={logsOpen}
            title={t('sidecarToggleLogsTitle')}
            onClick={handleToggleLogs}
          >
            <LogsGlyph />
            <span>{t('sidecarLogsLabel')}</span>
          </button>
        </div>
      </header>

      {isAndroidSidecar && (pausedSession || takeoverSession) && (
        <div
          className="sidecar-panel__agent-banner"
          data-testid="sidecar-android-agent-banner"
          role="status"
        >
          <div className="sidecar-panel__agent-banner-copy">
            <span className="sidecar-panel__agent-banner-badge">
              {pausedSession ? t('sidecarPausedForAuth') : t('sidecarManualControl')}
            </span>
            <span className="sidecar-panel__agent-banner-detail">
              {pausedSession
                ? t('sidecarPausedDetail', {
                    serial: pausedSession.deviceSerial,
                    target: pausedSession.sensitiveKind || pausedSession.package,
                  })
                : t('sidecarManualDetail', {
                    serial: takeoverSession?.deviceSerial ?? '',
                  })}
            </span>
          </div>
          <button
            type="button"
            className="sidecar-panel__pill sidecar-panel__pill--resume"
            disabled={androidControlBusy}
            onClick={() =>
              void handleAndroidResume((pausedSession ?? takeoverSession)?.deviceSerial)
            }
          >
            <PlayIcon size={11} />
            <span>{t('sidecarResumeAgent')}</span>
          </button>
        </div>
      )}

      {isAndroidSidecar && (
        <BrowserCostStrip
          summary={androidCostSummary}
          visible={costStripOpen}
          ariaLabel={t('sidecarCostTelemetryAria')}
          onRefresh={() => void refreshAndroidCost()}
        />
      )}

      <div
        className={`sidecar-panel__body${drivingSession ? ' sidecar-panel__body--agent-controlled' : ''}`}
        data-agent-controlled={drivingSession ? 'true' : undefined}
      >
        {isReadyFrame && snapshot?.entryUrl ? (
          <div className="sidecar-panel__frame-wrap">
            <iframe
              ref={iframeRef}
              key={`${sidecarId}:${reloadNonce}`}
              src={snapshot.entryUrl}
              title={resolvedTitle}
              className="sidecar-panel__frame"
              onLoad={handleIframeLoad}
            />
            {isResizing && (
              <div
                className="sidecar-panel__resize-shield"
                data-testid="sidecar-resize-shield"
                aria-hidden="true"
              />
            )}
          </div>
        ) : dotState === 'starting' || (busyAction === 'open' && !effectiveError) ? (
          <div className="sidecar-panel__state sidecar-panel__state--starting" role="status">
            <span className="loading-spinner" aria-hidden="true" />
            <p className="sidecar-panel__state-title">
              {t('sidecarStartingTitle', { title: resolvedTitle })}
            </p>
            <p className="sidecar-panel__state-message">{t('sidecarStartingMessage')}</p>
            <div className="sidecar-panel__state-actions">
              <button
                type="button"
                className="secondary-button sidecar-panel__state-btn"
                onClick={() => {
                  setLogsOpen(true);
                  void loadLogs(sidecarId);
                }}
              >
                {t('sidecarViewLogs')}
              </button>
            </div>
          </div>
        ) : dotState === 'crashed' ? (
          <div className="sidecar-panel__state sidecar-panel__state--crashed" role="alert">
            <span className="sidecar-panel__state-glyph" aria-hidden="true">
              <TriangleAlertIcon size={24} />
            </span>
            <p className="sidecar-panel__state-title">
              {t('sidecarCrashedTitle', { title: resolvedTitle })}
            </p>
            <p className="sidecar-panel__state-error">
              {effectiveError || t('sidecarCrashedFallback')}
            </p>
            <div className="sidecar-panel__state-actions">
              <button
                type="button"
                className="primary-button sidecar-panel__state-btn"
                disabled={busyAction !== null}
                onClick={() => void executeAction(snapshot ? 'restart' : 'open')}
              >
                {t('commonRetry')}
              </button>
              <button
                type="button"
                className="secondary-button sidecar-panel__state-btn"
                onClick={() => {
                  setLogsOpen(true);
                  void loadLogs(sidecarId);
                }}
              >
                {t('sidecarViewLogs')}
              </button>
            </div>
          </div>
        ) : (
          <div className="sidecar-panel__state sidecar-panel__state--stopped">
            <span className="sidecar-panel__state-glyph" aria-hidden="true">
              <PuzzleIcon size={24} strokeWidth={1.5} />
            </span>
            <p className="sidecar-panel__state-title">
              {t('sidecarStoppedTitle', { title: resolvedTitle })}
            </p>
            <p className="sidecar-panel__state-message">
              {effectiveError || t('sidecarStoppedFallback')}
            </p>
            <div className="sidecar-panel__state-actions">
              <button
                type="button"
                className="primary-button sidecar-panel__state-btn"
                disabled={busyAction !== null}
                onClick={() => void executeAction('start')}
              >
                {t('sidecarStart')}
              </button>
              <button
                type="button"
                className="secondary-button sidecar-panel__state-btn"
                onClick={() => {
                  setLogsOpen(true);
                  void loadLogs(sidecarId);
                }}
              >
                {t('sidecarViewLogs')}
              </button>
            </div>
          </div>
        )}

        {logsOpen && (
          <aside className="sidecar-panel__logs" aria-label={t('sidecarLogsDrawerAria')} data-testid="sidecar-logs-drawer">
            <div className="sidecar-panel__logs-header">
              <span>{t('sidecarLogsLabel')}</span>
              {snapshot?.logPath && (
                <span className="sidecar-panel__logs-path" title={snapshot.logPath}>
                  {snapshot.logPath}
                </span>
              )}
              <button
                type="button"
                className="sidecar-panel__icon-btn"
                aria-label={t('sidecarRefreshLogsAria')}
                disabled={logsLoading}
                onClick={() => void loadLogs(sidecarId)}
              >
                <RotateCwIcon size={11} />
              </button>
              <button
                type="button"
                className="sidecar-panel__icon-btn"
                aria-label={t('sidecarCloseLogsAria')}
                onClick={() => setLogsOpen(false)}
              >
                <XIcon size={12} />
              </button>
            </div>
            <pre className="sidecar-panel__logs-body">
              {logsLoading && logs.length === 0 ? (
                <span className="sidecar-panel__logs-empty">{t('sidecarLoadingLogs')}</span>
              ) : logsError ? (
                <span className="sidecar-panel__logs-empty">
                  {t('sidecarFailedLogs', { error: logsError })}
                </span>
              ) : logs.length > 0 ? (
                logs.join('\n')
              ) : (
                <span className="sidecar-panel__logs-empty">{t('sidecarNoLogs')}</span>
              )}
            </pre>
          </aside>
        )}
      </div>
    </section>
  );
};
