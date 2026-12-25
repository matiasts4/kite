import { useEffect, useRef } from 'react';
import type { BrowserSurfaceView } from '../../../types';
import { normalizeBrowserAddress } from './browserAddress';
import type { BrowserSurfaceSession } from './browserSurfaceSession';

export interface UseBrowserRequestedUrlOptions {
  session: BrowserSurfaceSession;
  requestedUrl?: string | null;
  navigationNonce?: number;
  isOccluded: boolean;
  busy: boolean;
  surfaces: BrowserSurfaceView[];
}

const handledSessionRequests = new WeakMap<BrowserSurfaceSession, string>();

function isLocalHtmlPreviewUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      parsed.pathname.startsWith('/__kite_preview/')
    );
  } catch {
    return false;
  }
}

function urlsMatch(left: string, right: string): boolean {
  if (left === right) return true;
  try {
    const a = new URL(left);
    const b = new URL(right);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

/**
 * Navigates a mounted `BrowserView` session when a host surface (such as Center Workbench)
 * opens or updates a browser tab with a requested URL, while deduplicating handled requests
 * across remounts and avoiding hijacking active agent-controlled tabs.
 */
export function useBrowserRequestedUrl({
  session,
  requestedUrl,
  navigationNonce,
  isOccluded,
  busy,
  surfaces,
}: UseBrowserRequestedUrlOptions): void {
  const surfacesRef = useRef(surfaces);
  surfacesRef.current = surfaces;

  useEffect(() => {
    const trimmed = requestedUrl?.trim() ?? '';
    if (!trimmed || isOccluded || busy) return;

    const requestKey = `${navigationNonce ?? 0}|${trimmed}`;
    if (handledSessionRequests.get(session) === requestKey) return;

    let normalized: string;
    try {
      normalized = normalizeBrowserAddress(trimmed);
    } catch {
      handledSessionRequests.set(session, requestKey);
      void session.openAddress(trimmed);
      return;
    }

    const current = session.getSnapshot().view;
    if (current && urlsMatch(current.displayUrl, normalized)) {
      handledSessionRequests.set(session, requestKey);
      if (navigationNonce !== undefined && isLocalHtmlPreviewUrl(normalized)) {
        void session.control('reload');
      }
      return;
    }

    const existingTab = surfacesRef.current.find((s) => urlsMatch(s.displayUrl, normalized));
    if (existingTab) {
      handledSessionRequests.set(session, requestKey);
      void session.attachSurface(existingTab).then(() => {
        if (navigationNonce !== undefined && isLocalHtmlPreviewUrl(normalized)) {
          void session.control('reload');
        }
      });
      return;
    }

    handledSessionRequests.set(session, requestKey);
    if (current && current.ownerKind === 'agent' && !current.takeoverRequested) {
      void session.detachToBlank().then(() => session.openAddress(normalized));
      return;
    }
    void session.openAddress(normalized);
  }, [busy, isOccluded, navigationNonce, requestedUrl, session]);
}
