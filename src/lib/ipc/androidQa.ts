import type { BrowserCostSummaryView } from '../../types';
import { invokeCommand } from './core';

export interface AndroidQaSessionSnapshot {
  deviceSerial: string;
  package: string;
  activity: string;
  agentActive: boolean;
  activeAction: string | null;
  pausedForAuth: boolean;
  sensitiveKind: string | null;
  takeoverRequested: boolean;
  crashCount: number;
  visitedScreens: string[];
  updatedAtMs: number;
}

export interface AndroidQaStateResponse {
  ok?: boolean;
  updated?: number;
  sessions: AndroidQaSessionSnapshot[];
  activeSerial?: string | null;
  activeCount: number;
  pausedCount: number;
  error?: string;
}

export function isAndroidPluginSidecar(sidecarId?: string | null): boolean {
  const norm = (sidecarId ?? '').trim().toLowerCase();
  return (
    norm === 'android-cli-plugin/device-hub' ||
    norm === 'device-hub' ||
    norm === 'android-cli-plugin/compose-preview' ||
    norm === 'compose-preview'
  );
}

export function isAndroidDeviceHubSidecar(sidecarId?: string | null): boolean {
  const norm = (sidecarId ?? '').trim().toLowerCase();
  return norm === 'android-cli-plugin/device-hub' || norm === 'device-hub';
}

export async function getAndroidQaState(): Promise<AndroidQaStateResponse> {
  return invokeCommand<AndroidQaStateResponse>('get_android_qa_state');
}

export async function takeoverAndroidQa(
  deviceSerial?: string | null
): Promise<AndroidQaStateResponse> {
  return invokeCommand<AndroidQaStateResponse>(
    'takeover_android_qa',
    deviceSerial ? { deviceSerial } : {}
  );
}

export async function resumeAndroidQa(
  deviceSerial?: string | null
): Promise<AndroidQaStateResponse> {
  return invokeCommand<AndroidQaStateResponse>(
    'resume_android_qa',
    deviceSerial ? { deviceSerial } : {}
  );
}

export async function getAndroidCostMetrics(params?: {
  sessionId?: string | null;
  limit?: number;
}): Promise<BrowserCostSummaryView & { ok?: boolean; error?: string }> {
  if (params?.sessionId || params?.limit !== undefined) {
    return invokeCommand<BrowserCostSummaryView & { ok?: boolean; error?: string }>(
      'get_android_cost_metrics',
      {
        sessionId: params.sessionId ?? null,
        limit: params.limit ?? 20,
      }
    );
  }
  return invokeCommand<BrowserCostSummaryView & { ok?: boolean; error?: string }>(
    'get_android_cost_metrics'
  );
}
