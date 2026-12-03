import type {
  BrowserActuationPolicy,
  BrowserApprovalDecision,
  BrowserCostSummaryView,
  BrowserSurfaceView,
  PendingBrowserApproval,
} from '../../types';
import { invokeCommand, isTauriEnvironment } from './core';

export interface BrowserOwnerRef {
  workspaceId: string;
  paneId: string;
  descriptorId: string;
}

export interface BrowserTargetRef extends BrowserOwnerRef {
  surfaceId: string;
}

export interface BrowserBoundsInput {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BrowserControlAction =
  | 'back'
  | 'forward'
  | 'reload'
  | 'stop'
  | 'openExternal'
  | 'startDesignMode'
  | 'stopDesignMode'
  | 'resetViewport';

export async function createBrowserSurface(
  url: string,
  bounds: { x: number; y: number; width: number; height: number },
  visible = true,
  workspaceId: string | null = null,
  surfaceId = 'b0000000-0000-4000-8000-000000000001',
  descriptorId = 'browser-main'
): Promise<BrowserSurfaceView> {
  return invokeCommand<BrowserSurfaceView>('create_browser_surface', {
    supportedSchemaVersion: 1,
    owner: {
      scope: 'workspace',
      workspaceId,
      windowLabel: 'main',
      descriptorId,
      surfaceId,
    },
    target: {
      surfaceId,
      descriptorId,
    },
    surfaceId,
    descriptorId,
    url,
    bounds,
    visible,
    designMode: false,
    confirmedByBuilder: true,
  });
}

export async function navigateBrowserSurface(
  surfaceId: string,
  descriptorId: string,
  url: string
): Promise<BrowserSurfaceView> {
  return invokeCommand<BrowserSurfaceView>('navigate_browser_surface', {
    supportedSchemaVersion: 1,
    target: { surfaceId, descriptorId },
    url,
  });
}

export async function controlBrowserSurface(
  surfaceId: string,
  descriptorId: string,
  action: string
): Promise<BrowserSurfaceView> {
  return invokeCommand<BrowserSurfaceView>('control_browser_surface', {
    supportedSchemaVersion: 1,
    target: { surfaceId, descriptorId },
    action,
  });
}

export async function closeBrowserSurface(
  surfaceId: string,
  descriptorId = 'browser-main'
): Promise<{ closed: true }> {
  return invokeCommand<{ closed: true }>('close_browser_surface', {
    supportedSchemaVersion: 1,
    target: { surfaceId, descriptorId },
  });
}

export async function readBrowserSurface(
  surfaceId: string,
  descriptorId: string
): Promise<BrowserSurfaceView> {
  return invokeCommand<BrowserSurfaceView>('read_browser_surface', {
    supportedSchemaVersion: 1,
    target: { surfaceId, descriptorId },
  });
}

export async function updateBrowserSurfacePresentation(
  surfaceId: string,
  descriptorId: string,
  bounds: BrowserBoundsInput,
  visible: boolean
): Promise<BrowserSurfaceView> {
  return invokeCommand<BrowserSurfaceView>('update_browser_surface_presentation', {
    supportedSchemaVersion: 1,
    target: { surfaceId, descriptorId },
    bounds,
    visible,
  });
}

export interface DiscoveredBrowserServer {
  url: string;
  host?: string;
  port: number;
  source: string;
  frameworkHint?: string | null;
  titleHint?: string | null;
  reachable?: boolean;
}

export interface BrowserScreenshotCaptureResult {
  ok: boolean;
  surfaceId?: string;
  mimeType?: string;
  format?: string;
  sha256?: string;
  deduplicated?: boolean;
  dataBase64?: string;
  error?: string;
}

export async function listBrowserSurfaces(
  workspaceId?: string | null
): Promise<{ surfaces: BrowserSurfaceView[] }> {
  return invokeCommand<{ surfaces: BrowserSurfaceView[] }>('list_browser_surfaces', {
    supportedSchemaVersion: 1,
    workspaceId: workspaceId ?? null,
  });
}

export async function takeoverBrowserSurface(
  surfaceId: string
): Promise<BrowserSurfaceView> {
  return invokeCommand<BrowserSurfaceView>('takeover_browser_surface', {
    supportedSchemaVersion: 1,
    surfaceId,
  });
}

export async function resumeBrowserSurface(
  surfaceId: string,
  threadId?: string | null
): Promise<BrowserSurfaceView> {
  return invokeCommand<BrowserSurfaceView>('resume_browser_surface', {
    supportedSchemaVersion: 1,
    surfaceId,
    threadId: threadId ?? null,
  });
}

export async function discoverBrowserServers(
  ports?: number[]
): Promise<{ servers: DiscoveredBrowserServer[] }> {
  return invokeCommand<{ servers: DiscoveredBrowserServer[] }>('discover_browser_servers', {
    supportedSchemaVersion: 1,
    ports: ports ?? [],
  });
}

export async function captureBrowserSurfaceScreenshot(
  surfaceId: string,
  format: 'png' | 'jpeg' = 'png',
  quality = 85,
  options?: { recordCost?: boolean; maxEdge?: number }
): Promise<BrowserScreenshotCaptureResult> {
  return invokeCommand<BrowserScreenshotCaptureResult>('capture_browser_surface_screenshot', {
    supportedSchemaVersion: 1,
    surfaceId,
    format,
    quality,
    ...(options?.recordCost !== undefined ? { recordCost: options.recordCost } : {}),
    ...(options?.maxEdge !== undefined ? { maxEdge: options.maxEdge } : {}),
  });
}

export async function setBrowserGlobalOcclusion(
  occluded: boolean
): Promise<{ ok: boolean; occluded: boolean; affected: number }> {
  if (!isTauriEnvironment()) {
    return { ok: true, occluded, affected: 0 };
  }
  return invokeCommand<{ ok: boolean; occluded: boolean; affected: number }>(
    'set_browser_global_occlusion',
    {
      supportedSchemaVersion: 1,
      occluded,
    }
  );
}

export async function browserAgentAction(
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return invokeCommand<Record<string, unknown>>('browser_agent_action', {
    supportedSchemaVersion: 1,
    ...payload,
  });
}

export async function listBrowserApprovals(): Promise<{
  ok?: boolean;
  pending: PendingBrowserApproval[];
  policy?: BrowserActuationPolicy;
}> {
  return invokeCommand<{
    ok?: boolean;
    pending: PendingBrowserApproval[];
    policy?: BrowserActuationPolicy;
  }>('list_browser_approvals');
}

export async function resolveBrowserApproval(params: {
  approvalId: string;
  decision: BrowserApprovalDecision;
  persistDeny?: boolean;
}): Promise<{
  ok: boolean;
  decision?: BrowserApprovalDecision;
  approval?: PendingBrowserApproval;
  policy?: BrowserActuationPolicy;
  error?: string;
}> {
  return invokeCommand('resolve_browser_approval', {
    approvalId: params.approvalId,
    decision: params.decision,
    persistDeny: params.persistDeny ?? false,
  });
}

export async function updateBrowserPolicy(
  policy: BrowserActuationPolicy
): Promise<{ ok: boolean; policy?: BrowserActuationPolicy; error?: string }> {
  return invokeCommand('update_browser_policy', { policy });
}

export async function getBrowserCostMetrics(params?: {
  sessionId?: string | null;
  limit?: number;
}): Promise<BrowserCostSummaryView & { ok?: boolean; error?: string }> {
  if (params?.sessionId || params?.limit !== undefined) {
    return invokeCommand<BrowserCostSummaryView & { ok?: boolean; error?: string }>(
      'get_browser_cost_metrics',
      {
        sessionId: params.sessionId ?? null,
        limit: params.limit ?? 20,
      }
    );
  }
  return invokeCommand<BrowserCostSummaryView & { ok?: boolean; error?: string }>(
    'get_browser_cost_metrics'
  );
}

export async function saveModelPricing(input: {
  modelPattern: string;
  inputUsdPer1m: number;
  cachedInputUsdPer1m: number;
  outputUsdPer1m: number;
  imageTokensPerShot: number;
}): Promise<{
  ok: boolean;
  saved?: unknown;
  summary?: BrowserCostSummaryView;
  error?: string;
}> {
  return invokeCommand('save_model_pricing', input);
}
