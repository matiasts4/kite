import { useEffect, useCallback, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserSurfaceView } from '../../../types';
import { isTauriEnvironment, type BrowserControlAction } from '../../../lib/ipc';

export const ATTACH_BROWSER_CONTEXT_EVENT = 'kite:attach-browser-context';

export interface BrowserPickedElementDetail {
  kind: 'element';
  surfaceId: string;
  url: string;
  title?: string;
  tag: string;
  selector: string;
  text?: string;
  outerHtml?: string;
  rect?: { x: number; y: number; width: number; height: number } | null;
  styles?: Record<string, string> | null;
}

export interface BrowserQuotedSelectionDetail {
  kind: 'quote';
  surfaceId: string;
  url: string;
  title?: string;
  text: string;
}

export type BrowserContextAttachDetail =
  | BrowserPickedElementDetail
  | BrowserQuotedSelectionDetail;

export interface UseBrowserContextActionsOptions {
  activeSurface: BrowserSurfaceView | null;
  busy: boolean;
  onControl: (action: BrowserControlAction) => void;
  onFocusAddress: () => void;
  onNewTab: () => void;
  onCloseActiveTab: () => void;
  onToggleFind?: () => void;
  isAgentControlled?: boolean;
  onTakeover?: () => void;
  onFlashNotice: (message: string) => void;
}

export function formatBrowserContextForComposer(detail: BrowserContextAttachDetail): string {
  if (detail.kind === 'quote') {
    const cleanText = detail.text.trim();
    if (!cleanText) return '';
    const source = detail.url ? ` (${detail.url})` : '';
    const quoted = cleanText
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join('\n');
    return `${quoted}\n— Quoted from browser${source}`;
  }

  const label = detail.selector || `<${detail.tag || 'element'}>`;
  const lines: string[] = [
    `[Browser Element: \`${label}\`${detail.url ? ` on \`${detail.url}\`` : ''}]`,
  ];
  if (detail.text) {
    lines.push(`- Text: "${detail.text}"`);
  }
  if (detail.rect && detail.rect.width > 0 && detail.rect.height > 0) {
    lines.push(`- Box: ${detail.rect.width}x${detail.rect.height}px`);
  }
  if (detail.outerHtml) {
    lines.push('```html', detail.outerHtml, '```');
  }
  return lines.join('\n');
}

export function useBrowserContextActions({
  activeSurface,
  busy,
  onControl,
  onFocusAddress,
  onNewTab,
  onCloseActiveTab,
  onToggleFind,
  isAgentControlled = false,
  onTakeover,
  onFlashNotice,
}: UseBrowserContextActionsOptions): {
  onPaneKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
} {
  const activeSurfaceId = activeSurface?.surfaceId ?? null;

  useEffect(() => {
    if (!isTauriEnvironment()) return undefined;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const register = (promise: Promise<() => void>, label: string) => {
      promise
        .then((unlisten) => {
          if (active) unlisteners.push(unlisten);
          else unlisten();
        })
        .catch((err) => {
          console.warn(`[useBrowserContextActions] Failed to subscribe to ${label}:`, err);
        });
    };

    register(
      listen<Omit<BrowserPickedElementDetail, 'kind'>>('browser:element-picked', (event) => {
        if (!active || !event.payload) return;
        if (activeSurfaceId && event.payload.surfaceId !== activeSurfaceId) return;
        const detail: BrowserPickedElementDetail = {
          kind: 'element',
          ...event.payload,
        };
        window.dispatchEvent(
          new CustomEvent<BrowserContextAttachDetail>(ATTACH_BROWSER_CONTEXT_EVENT, { detail })
        );
        onFlashNotice(`Attached ${detail.selector || detail.tag} to active chat.`);
      }),
      'browser:element-picked'
    );

    register(
      listen<Omit<BrowserQuotedSelectionDetail, 'kind'>>('browser:selection-quoted', (event) => {
        if (!active || !event.payload?.text) return;
        if (activeSurfaceId && event.payload.surfaceId !== activeSurfaceId) return;
        const detail: BrowserQuotedSelectionDetail = {
          kind: 'quote',
          ...event.payload,
        };
        window.dispatchEvent(
          new CustomEvent<BrowserContextAttachDetail>(ATTACH_BROWSER_CONTEXT_EVENT, { detail })
        );
        onFlashNotice('Quoted browser selection to active chat.');
      }),
      'browser:selection-quoted'
    );

    register(
      listen<{
        status?: string;
        surfaceId?: string;
        filename?: string;
        reason?: string;
      }>('browser:download-event', (event) => {
        if (!active || !event.payload) return;
        if (activeSurfaceId && event.payload.surfaceId && event.payload.surfaceId !== activeSurfaceId) {
          return;
        }
        const name = event.payload.filename || 'file';
        if (event.payload.status === 'blocked') {
          onFlashNotice(event.payload.reason || `Download blocked: ${name}`);
        } else if (event.payload.status === 'approval_required') {
          onFlashNotice(`Download requires approval: ${name}`);
        } else if (event.payload.status === 'started') {
          onFlashNotice(`Downloading ${name}…`);
        }
      }),
      'browser:download-event'
    );

    register(
      listen<{ parentSurfaceId?: string; reason?: string }>('browser:popup-blocked', (event) => {
        if (!active || !event.payload) return;
        if (activeSurfaceId && event.payload.parentSurfaceId !== activeSurfaceId) return;
        onFlashNotice(event.payload.reason || 'Popup navigation blocked by browser policy.');
      }),
      'browser:popup-blocked'
    );

    return () => {
      active = false;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [activeSurfaceId, onFlashNotice]);

  const onPaneKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (event.key === 'Escape' && isAgentControlled && onTakeover) {
        event.preventDefault();
        onTakeover();
        return;
      }

      if (event.key === 'F12' && activeSurface) {
        event.preventDefault();
        onControl('openDevTools');
        return;
      }

      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey) return;

      const lower = event.key.toLowerCase();
      if (lower === 'l') {
        event.preventDefault();
        if (event.shiftKey && activeSurface && !busy) {
          onControl('quoteSelection');
        } else {
          onFocusAddress();
        }
        return;
      }
      if (lower === 'f' && !event.shiftKey && activeSurface && onToggleFind) {
        event.preventDefault();
        onToggleFind();
        return;
      }
      if (lower === 'i' && event.shiftKey && activeSurface) {
        event.preventDefault();
        onControl('openDevTools');
        return;
      }
      if (inInput) return;

      if (lower === 'r' && activeSurface && !busy) {
        event.preventDefault();
        onControl('reload');
      } else if (lower === 't') {
        event.preventDefault();
        onNewTab();
      } else if (lower === 'w' && activeSurface) {
        event.preventDefault();
        onCloseActiveTab();
      } else if ((event.key === '=' || event.key === '+') && activeSurface && !busy) {
        event.preventDefault();
        onControl('zoomIn');
      } else if (event.key === '-' && activeSurface && !busy) {
        event.preventDefault();
        onControl('zoomOut');
      } else if (event.key === '0' && activeSurface && !busy) {
        event.preventDefault();
        onControl('zoomReset');
      }
    },
    [activeSurface, busy, isAgentControlled, onControl, onFocusAddress, onNewTab, onCloseActiveTab, onTakeover, onToggleFind]
  );

  return { onPaneKeyDown };
}
