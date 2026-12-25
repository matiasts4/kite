import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauriEnvironment } from '../../lib/ipc/core';
import { openFileInCenterWorkbench } from '../../lib/filePreviewNav';
import {
  buildSidecarThemeCssVariables,
  fileUriToLocalPath,
  getThreadNativeSwarmInfo,
  openNativeSwarmConversation,
} from '../../lib/ipc/nativeSwarm';
import type { SidecarStatusSnapshot } from '../../lib/ipc/pluginRuntime';

export interface UseSidecarIframeBridgeParams {
  iframeRef: MutableRefObject<HTMLIFrameElement | null>;
  snapshotRef: MutableRefObject<SidecarStatusSnapshot | null>;
  isNativeSwarm: boolean;
  selectedThreadId: string | null;
  workspaceId: string | null;
  onOpenFileInEditor?: (filePath: string) => void;
}

export function useSidecarIframeBridge({
  iframeRef,
  snapshotRef,
  isNativeSwarm,
  selectedThreadId,
  workspaceId,
  onOpenFileInEditor,
}: UseSidecarIframeBridgeParams): { handleIframeLoad: () => void } {
  const selectedThreadIdRef = useRef<string | null>(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;
  const workspaceIdRef = useRef<string | null>(workspaceId);
  workspaceIdRef.current = workspaceId;
  const onOpenFileInEditorRef = useRef(onOpenFileInEditor);
  onOpenFileInEditorRef.current = onOpenFileInEditor;
  const nativeConversationIdRef = useRef<string | null>(null);
  const hasResolvedNativeConvRef = useRef(false);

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
  }, [iframeRef]);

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
    [iframeRef, isNativeSwarm],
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
  }, [iframeRef, isNativeSwarm, postConversationToIframe, postThemeToIframe, snapshotRef]);

  const handleIframeLoad = useCallback(() => {
    postThemeToIframe();
    if (isNativeSwarm && hasResolvedNativeConvRef.current) {
      postConversationToIframe(nativeConversationIdRef.current);
    }
  }, [isNativeSwarm, postThemeToIframe, postConversationToIframe]);

  return { handleIframeLoad };
}
