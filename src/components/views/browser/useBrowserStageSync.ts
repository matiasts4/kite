// Kite Code — Browser Live Stage Sync & Atomic Voice Control Hook
// Publishes active RightDock browser telemetry into LiveStageSnapshot and
// bridges atomic voice takeover/resume events into BrowserView handlers.

import { useEffect, useRef } from 'react';
import type { BrowserSurfaceView } from '../../../types';
import {
  getLiveStageSnapshot,
  publishStageSnapshot,
} from '../../../lib/operator/context/stageSnapshot';
import type { BrowserAgentStepEntry } from './BrowserInspectorDrawer';

export const BROWSER_VOICE_CONTROL_EVENT = 'kite:browser:voice-control';

export interface BrowserVoiceControlEventDetail {
  action: 'takeover' | 'resume';
  surfaceId?: string;
}

export interface UseBrowserStageSyncOptions {
  view: BrowserSurfaceView | null;
  isAgentControlled: boolean;
  activeAgentSteps: readonly BrowserAgentStepEntry[];
  onTakeover: () => void | Promise<void>;
  onResume: () => void | Promise<void>;
}

function resolveLatestStepLabel(steps: readonly BrowserAgentStepEntry[]): string | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step?.status === 'running' && step.label?.trim()) {
      return step.label.trim();
    }
  }
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const label = steps[i]?.label?.trim();
    if (label) return label;
  }
  return null;
}

export function useBrowserStageSync({
  view,
  isAgentControlled,
  activeAgentSteps,
  onTakeover,
  onResume,
}: UseBrowserStageSyncOptions): void {
  const onTakeoverRef = useRef(onTakeover);
  onTakeoverRef.current = onTakeover;
  const onResumeRef = useRef(onResume);
  onResumeRef.current = onResume;
  const surfaceId = view?.surfaceId ?? null;
  const surfaceIdRef = useRef<string | null>(surfaceId);
  surfaceIdRef.current = surfaceId;
  const displayUrl = view?.displayUrl ?? null;
  const title = view?.title ?? null;
  const takeoverRequested = Boolean(view?.takeoverRequested);
  const latestStepLabel = resolveLatestStepLabel(activeAgentSteps);

  useEffect(() => {
    publishStageSnapshot({
      browserSurfaceId: surfaceId,
      browserUrl: displayUrl,
      browserTitle: title,
      browserAgentControlled: isAgentControlled,
      browserTakeoverRequested: takeoverRequested,
      browserActiveStepLabel: latestStepLabel,
    });
  }, [surfaceId, displayUrl, title, isAgentControlled, takeoverRequested, latestStepLabel]);

  useEffect(() => {
    return () => {
      const activeId = surfaceIdRef.current;
      if (activeId && getLiveStageSnapshot().browserSurfaceId === activeId) {
        publishStageSnapshot({
          browserAgentControlled: false,
          browserTakeoverRequested: false,
          browserActiveStepLabel: null,
        });
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onVoiceControl = (event: Event) => {
      const detail = (event as CustomEvent<BrowserVoiceControlEventDetail | undefined>).detail;
      if (!detail) return;
      if (detail.surfaceId && detail.surfaceId !== surfaceIdRef.current) return;
      if (detail.action === 'takeover') {
        void onTakeoverRef.current();
      } else if (detail.action === 'resume') {
        void onResumeRef.current();
      }
    };
    window.addEventListener(BROWSER_VOICE_CONTROL_EVENT, onVoiceControl);
    return () => window.removeEventListener(BROWSER_VOICE_CONTROL_EVENT, onVoiceControl);
  }, []);
}
