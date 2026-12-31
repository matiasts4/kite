import type {
  AgentBrowserEngine,
  BloodRuntimeConfig,
  BloodTransportMode,
  BrowserActuationPolicy,
  BrowserApprovalDecision,
  BrowserCostSummaryView,
  BrowserEngineMode,
  BrowserEngineStatus,
  BrowserSurfaceView,
  LocalChromeConfig,
  PendingBrowserApproval,
  TabDiscardPolicy,
} from '../../types';
import { invokeCommand, invokeFlatCommand, isTauriEnvironment } from './core';

export interface BrowserOwnerRef {
  workspaceId: string;
  paneId: string;
  descriptorId: string;
  ownerThreadId?: string | null;
}

export interface BrowserTargetRef extends BrowserOwnerRef {
  surfaceId: string;
}

export interface BrowserBoundsInput {
  x: number;
  y: number;
  width: number;
  height: number;
  zoom?: number;
}

export type BrowserControlAction =
  | 'back'
  | 'forward'
  | 'reload'
  | 'stop'
  | 'openExternal'
  | 'startDesignMode'
  | 'stopDesignMode'
  | 'resetViewport'
  | 'openDevTools'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'quoteSelection';

export async function createBrowserSurface(
  url: string,
  bounds: BrowserBoundsInput,
  visible = true,
  workspaceId: string | null = null,
  surfaceId = 'b0000000-0000-4000-8000-000000000001',
  descriptorId = 'browser-main',
  ownerThreadId: string | null = null
): Promise<BrowserSurfaceView> {
  const normalizedThreadId =
    typeof ownerThreadId === 'string' && ownerThreadId.trim().length > 0
      ? ownerThreadId.trim()
      : null;
  return invokeCommand<BrowserSurfaceView>('create_browser_surface', {
    supportedSchemaVersion: 1,
    owner: {
      scope: normalizedThreadId ? 'thread' : 'workspace',
      workspaceId,
      windowLabel: 'main',
      descriptorId,
      surfaceId,
      ...(normalizedThreadId ? { ownerThreadId: normalizedThreadId } : {}),
    },
    target: {
      surfaceId,
      descriptorId,
    },
    surfaceId,
    descriptorId,
    ...(normalizedThreadId ? { ownerThreadId: normalizedThreadId } : {}),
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

export async function resizeBrowserSurfaceBounds(
  surfaceId: string,
  descriptorId: string,
  bounds: BrowserBoundsInput
): Promise<{ ok: boolean }> {
  return invokeCommand<{ ok: boolean }>('resize_browser_surface_bounds', {
    supportedSchemaVersion: 1,
    target: { surfaceId, descriptorId },
    bounds,
  });
}

export async function setBrowserDragPassthrough(
  enabled: boolean
): Promise<{ ok: boolean; enabled: boolean; affected: number }> {
  if (!isTauriEnvironment()) {
    return { ok: true, enabled, affected: 0 };
  }
  return invokeCommand<{ ok: boolean; enabled: boolean; affected: number }>(
    'set_browser_drag_passthrough',
    {
      supportedSchemaVersion: 1,
      enabled,
    }
  );
}

export interface BrowserFindInPageResult {
  ok: boolean;
  query: string;
  activeIndex: number;
  totalMatches: number;
  error?: string;
}

export async function findInBrowserSurface(params: {
  surfaceId: string;
  query: string;
  forward?: boolean;
  clear?: boolean;
}): Promise<BrowserFindInPageResult> {
  return invokeCommand<BrowserFindInPageResult>('browser_find_in_page', {
    supportedSchemaVersion: 1,
    surfaceId: params.surfaceId,
    query: params.query,
    forward: params.forward ?? true,
    clear: params.clear ?? false,
  });
}

export interface BrowserDiagnosticsResponse {
  ok: boolean;
  surfaceId: string;
  console: Array<{
    level: string;
    text: string;
    url?: string;
    line?: number;
    tsMs?: number;
  }>;
  network: Array<{
    method: string;
    url: string;
    status?: number;
    resourceType?: string;
    durationMs?: number;
    failed?: boolean;
    errorText?: string;
    tsMs?: number;
  }>;
  errorsCount: number;
}

export async function getBrowserDiagnostics(
  surfaceId: string
): Promise<BrowserDiagnosticsResponse> {
  return invokeCommand<BrowserDiagnosticsResponse>('get_browser_diagnostics', {
    supportedSchemaVersion: 1,
    surfaceId,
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
  nodeId?: string | null;
  nodeName?: string | null;
  proxyUrl?: string | null;
  branch?: string | null;
  routeName?: string | null;
}

export interface BrowserScreenshotCaptureResult {
  ok: boolean;
  surfaceId?: string;
  mimeType?: string;
  format?: string;
  sha256?: string;
  deduplicated?: boolean;
  dataBase64?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  error?: string;
}

export async function listBrowserSurfaces(
  workspaceId?: string | null,
  options?: { ownerThreadId?: string | null; scope?: 'code' | 'thread' }
): Promise<{ surfaces: BrowserSurfaceView[] }> {
  const payload: Record<string, unknown> = {
    supportedSchemaVersion: 1,
    workspaceId: workspaceId ?? null,
  };
  if (options?.ownerThreadId !== undefined) {
    payload.ownerThreadId = options.ownerThreadId;
  }
  if (options?.scope !== undefined) {
    payload.scope = options.scope;
  }
  return invokeCommand<{ surfaces: BrowserSurfaceView[] }>('list_browser_surfaces', payload);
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

export interface BrowserOcclusionCutoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
  radius?: number;
}

export async function setBrowserGlobalOcclusion(
  occluded: boolean,
  cutouts?: readonly BrowserOcclusionCutoutRect[],
): Promise<{ ok: boolean; occluded: boolean; cutoutCount?: number; affected: number }> {
  if (!isTauriEnvironment()) {
    return { ok: true, occluded, cutoutCount: cutouts?.length ?? 0, affected: 0 };
  }
  return invokeCommand<{ ok: boolean; occluded: boolean; cutoutCount?: number; affected: number }>(
    'set_browser_global_occlusion',
    {
      supportedSchemaVersion: 1,
      occluded,
      ...(cutouts !== undefined ? { cutouts } : {}),
    },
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

export interface BrowserPolicyUpdatePatch {
  autoAllowDiscoveredLoopback?: boolean;
  allowCrossOriginIframes?: boolean;
  jsEvalPolicy?: 'ask' | 'allow' | 'deny';
  addAllowRule?: string;
  addDenyRule?: string;
  removeRule?: string;
  allowJsEvalDomain?: string;
  removeJsEvalDomain?: string;
  addDownloadAllowRule?: string;
  addDownloadDenyRule?: string;
  removeDownloadRule?: string;
  downloadDir?: string | null;
  discardPolicy?: Partial<TabDiscardPolicy>;
}

export async function getBrowserPolicy(): Promise<{
  ok: boolean;
  policy?: BrowserActuationPolicy;
  error?: string;
}> {
  return invokeCommand('get_browser_policy');
}

export async function updateBrowserPolicy(
  patch: BrowserPolicyUpdatePatch
): Promise<{ ok: boolean; policy?: BrowserActuationPolicy; error?: string }> {
  return invokeCommand('update_browser_policy', { ...patch });
}

export async function clearBrowserSessionData(): Promise<{
  ok: boolean;
  clearedSurfaces?: number;
  clearedProfile?: boolean;
  error?: string;
}> {
  return invokeCommand('clear_browser_session_data');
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
  cacheWrite5mUsdPer1m?: number;
  cacheWrite1hUsdPer1m?: number;
}): Promise<{
  ok: boolean;
  saved?: unknown;
  summary?: BrowserCostSummaryView;
  error?: string;
}> {
  return invokeCommand('save_model_pricing', input);
}

export type LoopGuardMode = 'off' | 'on';
export type LoopGuardLevel = 'conservative' | 'default' | 'aggressive';
export type EnvFactsMode = 'off' | 'envfacts' | 'on';
export type ToolPruneMode = 'off' | 'propose' | 'auto';

export interface CtxEconomyConfigValues {
  enabled: boolean;
  shadow: boolean;
  loop_guard: LoopGuardMode;
  loop_guard_level: LoopGuardLevel;
  loop_guard_nudges: number;
  env_facts: EnvFactsMode;
  env_facts_propose_every: number;
  env_facts_max_facts: number;
  env_facts_max_tokens: number;
  tool_prune: ToolPruneMode;
  tool_prune_evidence: number;
  tool_prune_min_sessions: number;
  tool_prune_sessions: number;
  tool_prune_quiet_minutes: number;
  history_import: boolean;
}

export interface CtxEconomyFactSummary {
  fact_id?: string;
  layer?: string;
  family?: string;
  state?: string;
  claim?: string;
}

export interface CtxEconomyConfigResponse {
  ok: boolean;
  error?: string;
  repoKey?: string;
  host?: string;
  role?: string;
  config?: CtxEconomyConfigValues;
  facts?: CtxEconomyFactSummary[];
  forgottenFacts?: CtxEconomyFactSummary[];
  toolPrune?: {
    summary?: {
      tracked_tools?: number;
      applied_count?: number;
      kept_count?: number;
      pending_count?: number;
    };
    appliedTools?: string[];
  };
  loopGuard?: {
    nudges?: number;
    aborts?: number;
    shadow_events?: number;
    resolved_samples?: number;
    envelope?: number | null;
  };
}

export interface SetCtxEconomyConfigRequest {
  cwd?: string;
  scope?: 'global' | 'repo';
  host?: string;
  role?: string;
  updates?: {
    enabled?: boolean;
    shadow?: boolean;
    loopGuard?: LoopGuardMode;
    loopGuardLevel?: LoopGuardLevel;
    loopGuardNudges?: number;
    envFacts?: EnvFactsMode;
    toolPrune?: ToolPruneMode;
    toolPruneQuietMinutes?: number;
  };
  forgetFactIds?: string[];
  unforgetFactIds?: string[];
  restoreTools?: string[];
  restoreAllTools?: boolean;
  resetEnvelope?: boolean;
}

export async function getCtxEconomyConfig(request?: {
  cwd?: string;
  host?: string;
  role?: string;
}): Promise<CtxEconomyConfigResponse> {
  return invokeCommand<CtxEconomyConfigResponse>('get_ctx_economy_config', request ?? {});
}

export async function setCtxEconomyConfig(
  request: SetCtxEconomyConfigRequest
): Promise<CtxEconomyConfigResponse> {
  return invokeCommand<CtxEconomyConfigResponse>(
    'set_ctx_economy_config',
    request as Record<string, unknown>
  );
}

export type BrowserProfileKindDto = 'default' | 'persistent' | 'ephemeral';

export interface BrowserProfileSpecDto {
  profileId: string;
  displayName: string;
  kind: BrowserProfileKindDto;
  webviewProfileName: string;
  dataDirRelative: string;
}

export async function listBrowserProfiles(): Promise<BrowserProfileSpecDto[]> {
  return invokeFlatCommand<BrowserProfileSpecDto[]>('list_browser_profiles');
}

export async function registerBrowserProfile(params: {
  profileId: string;
  displayName: string;
  kind: BrowserProfileKindDto;
}): Promise<BrowserProfileSpecDto> {
  return invokeFlatCommand<BrowserProfileSpecDto>('register_browser_profile', {
    profileId: params.profileId,
    displayName: params.displayName,
    kind: params.kind,
  });
}

export async function resolveBrowserProfile(params: {
  profileId?: string | null;
  isolated: boolean;
  displayName?: string | null;
}): Promise<BrowserProfileSpecDto> {
  return invokeFlatCommand<BrowserProfileSpecDto>('resolve_browser_profile', {
    profileId: params.profileId ?? null,
    isolated: params.isolated,
    displayName: params.displayName ?? null,
  });
}

export async function removeBrowserProfile(profileId: string): Promise<boolean> {
  return invokeFlatCommand<boolean>('remove_browser_profile', { profileId });
}

export async function getBrowserEngineStatus(): Promise<{
  ok: boolean;
  status?: BrowserEngineStatus;
  error?: string;
}> {
  return invokeCommand('get_browser_engine_status');
}

export async function setBrowserEngineMode(params: {
  engineMode?: BrowserEngineMode;
  agentEngine?: AgentBrowserEngine;
  bloodTransport?: BloodTransportMode;
  externalCdpUrl?: string | null;
  binaryPath?: string | null;
  wslDistro?: string | null;
  bloodRuntime?: Partial<BloodRuntimeConfig>;
  localChrome?: Partial<LocalChromeConfig>;
}): Promise<{
  ok: boolean;
  policy?: BrowserActuationPolicy;
  status?: BrowserEngineStatus;
  closedWebview2Surfaces?: number;
  error?: string;
}> {
  return invokeCommand('set_browser_engine_mode', params as Record<string, unknown>);
}

export async function installBloodBrowserRuntime(params?: {
  transport?: BloodTransportMode;
  version?: string;
}): Promise<{
  ok: boolean;
  version?: string;
  asset?: string;
  sha256?: string;
  binaryPath?: string;
  status?: BrowserEngineStatus;
  error?: string;
}> {
  return invokeCommand('install_blood_browser_runtime', (params ?? {}) as Record<string, unknown>);
}

export async function startBloodBrowserRuntime(): Promise<{
  ok: boolean;
  transport?: BloodTransportMode;
  baseUrl?: string;
  status?: BrowserEngineStatus;
  error?: string;
}> {
  return invokeCommand('start_blood_browser_runtime');
}

export async function stopBloodBrowserRuntime(): Promise<{
  ok: boolean;
  status?: BrowserEngineStatus;
  error?: string;
}> {
  return invokeCommand('stop_blood_browser_runtime');
}

export interface BloodBrowserFrameDto {
  ok: boolean;
  surfaceId: string;
  dataBase64?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  streamed?: boolean;
  skipped?: boolean;
  engine?: string;
}

export type BloodBrowserInputPayload =
  | {
      kind: 'mouse';
      eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle' | 'none';
      clickCount?: number;
      modifiers?: number;
      deltaX?: number;
      deltaY?: number;
      skipCapture?: boolean;
    }
  | {
      kind: 'key';
      eventType: 'keyDown' | 'keyUp' | 'char';
      key: string;
      code?: string;
      text?: string;
      modifiers?: number;
      skipCapture?: boolean;
    }
  | { kind: 'text'; text: string; skipCapture?: boolean }
  | { kind: 'resize'; width: number; height: number; deviceScaleFactor?: number }
  | { kind: 'watch'; width?: number; height?: number; deviceScaleFactor?: number }
  | { kind: 'unwatch' }
  | { kind: 'refresh' };

export async function dispatchBloodBrowserInput(
  surfaceId: string,
  input: BloodBrowserInputPayload
): Promise<BloodBrowserFrameDto> {
  return invokeCommand<BloodBrowserFrameDto>('dispatch_blood_browser_input', {
    surfaceId,
    ...input,
  });
}

export async function captureBloodBrowserFrame(
  surfaceId: string,
  format: 'png' | 'jpeg' = 'png',
  quality = 85
): Promise<BloodBrowserFrameDto> {
  return invokeCommand<BloodBrowserFrameDto>('capture_blood_browser_frame', {
    surfaceId,
    format,
    quality,
  });
}

export interface LocalChromeProfileDto {
  directory: string;
  displayName: string;
  accountHint?: string | null;
  isDefault: boolean;
}

export interface LocalChromeInstallationDto {
  kind: 'chrome' | 'edge' | 'brave' | 'chromium' | string;
  browserName: string;
  userDataDir: string;
  executablePath?: string | null;
  activePort?: {
    port: number;
    wsPath: string;
    wsUrl: string;
    httpBaseUrl: string;
  } | null;
  profiles: LocalChromeProfileDto[];
}

export interface LocalChromeAttachStatusDto {
  connected: boolean;
  endpoint?: string | null;
  browserWsUrl?: string | null;
  browserVersion?: string | null;
  browserName?: string | null;
  profileDirectory?: string | null;
  kiteOwnedTabCount: number;
  lastError?: string | null;
}

export async function discoverLocalChromeProfiles(params?: {
  userDataDir?: string | null;
}): Promise<{
  ok: boolean;
  status?: LocalChromeAttachStatusDto;
  installations?: LocalChromeInstallationDto[];
  error?: string;
}> {
  return invokeCommand('discover_local_chrome_profiles', (params ?? {}) as Record<string, unknown>);
}

export async function connectLocalChromeBrowser(params?: {
  browserKind?: string | null;
  executablePath?: string | null;
  profileDirectory?: string | null;
  userDataDir?: string | null;
  cdpPort?: number | null;
  launchIfNeeded?: boolean;
}): Promise<{
  ok: boolean;
  chromeStatus?: LocalChromeAttachStatusDto;
  engineStatus?: BrowserEngineStatus;
  installations?: LocalChromeInstallationDto[];
  error?: string;
}> {
  return invokeCommand('connect_local_chrome_browser', (params ?? {}) as Record<string, unknown>);
}

export async function disconnectLocalChromeBrowser(params?: {
  closeOwnedTabs?: boolean;
}): Promise<{
  ok: boolean;
  chromeStatus?: LocalChromeAttachStatusDto;
  engineStatus?: BrowserEngineStatus;
  error?: string;
}> {
  return invokeCommand('disconnect_local_chrome_browser', (params ?? {}) as Record<string, unknown>);
}
