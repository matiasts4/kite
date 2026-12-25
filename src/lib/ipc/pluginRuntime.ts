import { invokeCommand, invokeFlatCommand, isTauriEnvironment } from './core';

export type PluginSourceKind = 'workspace' | 'globalKite' | 'sharedSystem';
export type PluginManifestFormat =
  | 'native'
  | 'claude'
  | 'cursor'
  | 'geminiExtension'
  | 'legacyManifest';
export type SidecarStateKind =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'unhealthy'
  | 'crashed'
  | 'stopping';

export type SidecarAvailabilityStatus =
  | 'active'
  | 'pluginDisabled'
  | 'sharedRootsDisabled'
  | 'notInstalled';

export interface SidecarAvailabilityDto {
  requestedId: string;
  resolvedNamespacedId?: string | null;
  status: SidecarAvailabilityStatus;
  pluginId?: string | null;
  pluginName?: string | null;
  pluginDisplayName?: string | null;
  sidecarDisplayName?: string | null;
  source?: PluginSourceKind | null;
  rootPath?: string | null;
  sharedRootsEnabled: boolean;
  reason: string;
}

export interface SharedRootPluginPreviewDto {
  dirId: string;
  name: string;
  displayName: string;
  description: string;
  rootPath: string;
  sidecarCount: number;
  mcpServerCount: number;
  skillCount: number;
}

export interface SidecarUiView {
  title: string;
  path: string;
  entrypoint: string;
}

export interface SidecarStatusSnapshot {
  namespacedId: string;
  sidecarId: string;
  pluginId: string;
  pluginName: string;
  displayName: string;
  description: string;
  hasWebUi: boolean;
  views: SidecarUiView[];
  state: SidecarStateKind;
  pid?: number | null;
  upstreamPort?: number | null;
  proxyPort?: number | null;
  proxyUrl?: string | null;
  entryUrl?: string | null;
  logPath: string;
  restartCount: number;
  lastError?: string | null;
  startedAtMs?: number | null;
  builtin?: string | null;
}

export interface PluginSkillSummaryDto {
  id: string;
  name: string;
  description: string;
}

export interface PluginMcpSummaryDto {
  id: string;
  serverName: string;
  transport: string;
  needsConfig?: boolean;
}

export interface PluginConfigFieldSchema {
  key: string;
  label: string;
  description?: string | null;
  placeholder?: string | null;
  secret?: boolean;
  required?: boolean;
  defaultValue?: string | null;
}

export interface PluginConfigFieldStatusDto {
  key: string;
  label: string;
  description?: string | null;
  placeholder?: string | null;
  secret: boolean;
  required: boolean;
  defaultValue?: string | null;
  isSet: boolean;
  value?: string | null;
}

export interface PluginConfigSaveResultDto {
  dirId?: string;
  missingRequiredConfig?: string[];
  fields: PluginConfigFieldStatusDto[];
  plugins?: PluginRecordDto[];
}

export interface PluginMcpTestResultDto {
  serverId: string;
  serverName?: string;
  ok: boolean;
  transport: string;
  toolCount?: number | null;
  toolNames?: string[];
  latencyMs: number;
  message?: string | null;
  error?: string | null;
}

export type PluginUiContributionKind = 'sidecar-view' | 'mcp-app' | 'overlay';
export type PluginUiPlacement =
  | 'right-dock'
  | 'bottom-drawer'
  | 'overlay-dialog'
  | 'overlay-popup'
  | 'layout-surface';

export interface PluginUiContributionDto {
  id: string;
  title: string;
  kind: PluginUiContributionKind;
  target: string;
  placement: PluginUiPlacement;
  overlayWidthPx?: number | null;
  overlayHeightPx?: number | null;
  paletteKeywords: string[];
}

export type PluginAuditRiskLevel = 'low' | 'medium' | 'high';

export interface PluginAuditFindingDto {
  category: string;
  severity: PluginAuditRiskLevel;
  summary: string;
  detail?: string | null;
}

export interface PluginAuditSummaryDto {
  pluginId: string;
  displayName: string;
  riskLevel: PluginAuditRiskLevel;
  runsCommands: string[];
  networkEndpoints: string[];
  envVarKeys: string[];
  redactedEnvPreview: Record<string, string>;
  sidecarCount: number;
  mcpServerCount: number;
  skillCount: number;
  hasHooks: boolean;
  uiContributionCount: number;
  findings: PluginAuditFindingDto[];
}

export interface PluginRecordDto {
  dirId: string;
  name: string;
  displayName: string;
  description: string;
  version?: string | null;
  author?: string | null;
  homepage?: string | null;
  repository?: string | null;
  license?: string | null;
  keywords: string[];
  suggestedPrompts: string[];
  logoDataUri?: string | null;
  source: PluginSourceKind;
  format: PluginManifestFormat;
  rootPath: string;
  enabled: boolean;
  canUninstall: boolean;
  hasHooks: boolean;
  skills: PluginSkillSummaryDto[];
  ruleNames: string[];
  agentSlugs: string[];
  mcpServers: PluginMcpSummaryDto[];
  sidecars: SidecarStatusSnapshot[];
  configSchema?: PluginConfigFieldSchema[];
  missingRequiredConfig?: string[];
  uiContributions?: PluginUiContributionDto[];
}

export interface PluginRuntimeSettings {
  enableSharedSystemRoots: boolean;
  extraPluginDirs: string[];
  autoStartUiSidecars: boolean;
}

export const DEFAULT_PLUGIN_RUNTIME_SETTINGS: PluginRuntimeSettings = {
  enableSharedSystemRoots: false,
  extraPluginDirs: [],
  autoStartUiSidecars: false,
};

export interface KiteCoreModuleDto {
  id: string;
  name: string;
  description: string;
  category: string;
  alwaysActive: boolean;
}

export const DEFAULT_KITE_CORE_MODULES: readonly KiteCoreModuleDto[] = [
  {
    id: 'kite-dispatch',
    name: 'Kite Dispatch',
    description: 'Native subagent orchestration, swarm messaging, and RightDock threads.',
    category: 'Orchestration',
    alwaysActive: true,
  },
  {
    id: 'kite-ctx',
    name: 'Kite Context Engine',
    description: 'Lossless command folding, read caching, and token economy.',
    category: 'Context',
    alwaysActive: true,
  },
  {
    id: 'kite_browser',
    name: 'Kite Browser',
    description: 'Embedded RightDock browser automation with layout snapshots.',
    category: 'Browser',
    alwaysActive: true,
  },
  {
    id: 'kite_android',
    name: 'Kite Android',
    description: 'ADB, AVD, and Device Hub inspection with compact UI trees.',
    category: 'Mobile',
    alwaysActive: true,
  },
  {
    id: 'kite-space',
    name: 'KiteSpace',
    description: 'Isolated CoW/worktree agent workspaces, progressive peer radar, and transactional Git landing.',
    category: 'Workspaces',
    alwaysActive: true,
  },
];

export async function listKiteCoreModules(): Promise<KiteCoreModuleDto[]> {
  if (!isTauriEnvironment()) return [...DEFAULT_KITE_CORE_MODULES];
  try {
    const res = await invokeCommand<KiteCoreModuleDto[]>('plugin_runtime_list_core_modules');
    return Array.isArray(res) && res.length > 0 ? res : [...DEFAULT_KITE_CORE_MODULES];
  } catch (err) {
    console.warn('[IPC] listKiteCoreModules failed:', err);
    return [...DEFAULT_KITE_CORE_MODULES];
  }
}

export async function listInstalledPlugins(
  opts?: { workspaceId?: string | null; workspacePath?: string | null; refresh?: boolean },
): Promise<PluginRecordDto[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<PluginRecordDto[]>('plugin_runtime_list', opts ?? {});
  return Array.isArray(res) ? res : [];
}

export async function refreshInstalledPlugins(
  opts?: { workspaceId?: string | null; workspacePath?: string | null },
): Promise<PluginRecordDto[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<PluginRecordDto[]>('plugin_runtime_refresh', opts ?? {});
  return Array.isArray(res) ? res : [];
}

export async function getPluginRuntimeSettings(): Promise<PluginRuntimeSettings> {
  if (!isTauriEnvironment()) return DEFAULT_PLUGIN_RUNTIME_SETTINGS;
  return invokeCommand<PluginRuntimeSettings>('plugin_runtime_get_settings');
}

export async function savePluginRuntimeSettings(
  settings: PluginRuntimeSettings,
  workspaceId?: string | null,
): Promise<PluginRuntimeSettings> {
  return invokeCommand<PluginRuntimeSettings>('plugin_runtime_save_settings', {
    settings,
    workspaceId: workspaceId ?? undefined,
  });
}

export async function setInstalledPluginEnabled(
  dirId: string,
  enabled: boolean,
  workspaceId?: string | null,
): Promise<PluginRecordDto[]> {
  const res = await invokeCommand<PluginRecordDto[]>('plugin_runtime_set_enabled', {
    dirId,
    enabled,
    workspaceId: workspaceId ?? undefined,
  });
  return Array.isArray(res) ? res : [];
}

export async function installPluginFromFolder(
  path: string,
  workspaceId?: string | null,
): Promise<PluginRecordDto> {
  return invokeCommand<PluginRecordDto>('plugin_runtime_install_folder', {
    path,
    workspaceId: workspaceId ?? undefined,
  });
}

export async function installPluginFromGit(
  repoUrl: string,
  opts?: { gitRef?: string; subdir?: string; workspaceId?: string | null },
): Promise<PluginRecordDto> {
  return invokeCommand<PluginRecordDto>('plugin_runtime_install_git', {
    repoUrl,
    gitRef: opts?.gitRef,
    subdir: opts?.subdir,
    workspaceId: opts?.workspaceId ?? undefined,
  });
}

export interface CustomMcpInstallSpec {
  name?: string;
  displayName?: string;
  description?: string;
  transport?: 'stdio' | 'http' | 'json';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  rawJson?: string;
}

export async function installPluginFromArchive(
  path: string,
  workspaceId?: string | null,
): Promise<PluginRecordDto> {
  return invokeCommand<PluginRecordDto>('plugin_runtime_install_archive', {
    path,
    workspaceId: workspaceId ?? undefined,
  });
}

export async function installCustomMcpServer(
  spec: CustomMcpInstallSpec,
  workspaceId?: string | null,
): Promise<PluginRecordDto> {
  return invokeCommand<PluginRecordDto>('plugin_runtime_install_custom_mcp', {
    spec,
    workspaceId: workspaceId ?? undefined,
  });
}

export async function uninstallInstalledPlugin(
  dirId: string,
  workspaceId?: string | null,
): Promise<void> {
  await invokeCommand<void>('plugin_runtime_uninstall', {
    dirId,
    workspaceId: workspaceId ?? undefined,
  });
}

export async function pickPluginInstallPath(
  mode: 'folder' | 'archive' = 'folder',
): Promise<string | null> {
  if (!isTauriEnvironment()) return null;
  return invokeCommand<string | null>('plugin_runtime_pick_folder', { mode });
}

export async function runSidecarAction(
  namespacedId: string,
  action: 'start' | 'stop' | 'restart' | 'open',
  opts?: { viewPath?: string; workspaceId?: string | null },
): Promise<SidecarStatusSnapshot> {
  return invokeCommand<SidecarStatusSnapshot>('plugin_runtime_sidecar_action', {
    namespacedId,
    action,
    viewPath: opts?.viewPath,
    workspaceId: opts?.workspaceId ?? undefined,
  });
}

export async function fetchSidecarLogs(
  namespacedId: string,
  tailLines = 200,
): Promise<string[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<string[]>('plugin_runtime_sidecar_logs', {
    namespacedId,
    tailLines,
  });
  return Array.isArray(res) ? res : [];
}

export async function listUiSidecars(
  workspaceId?: string | null,
): Promise<SidecarStatusSnapshot[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<SidecarStatusSnapshot[]>(
    'plugin_runtime_list_sidecars',
    workspaceId ? { workspaceId } : {},
  );
  return Array.isArray(res) ? res : [];
}

export async function diagnoseSidecarAvailability(
  namespacedId: string,
  opts?: { workspaceId?: string | null },
): Promise<SidecarAvailabilityDto | null> {
  if (!isTauriEnvironment()) return null;
  return invokeCommand<SidecarAvailabilityDto>('plugin_runtime_diagnose_sidecar', {
    namespacedId,
    workspaceId: opts?.workspaceId ?? undefined,
  });
}

export async function previewSharedRootPlugins(): Promise<SharedRootPluginPreviewDto[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<SharedRootPluginPreviewDto[]>(
    'plugin_runtime_preview_shared_roots',
  );
  return Array.isArray(res) ? res : [];
}

export async function getPluginConfig(
  dirId: string,
  workspaceId?: string | null,
): Promise<PluginConfigFieldStatusDto[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<PluginConfigFieldStatusDto[]>('plugin_runtime_get_config', {
    dirId,
    workspaceId: workspaceId ?? undefined,
  });
  return Array.isArray(res) ? res : [];
}

export async function savePluginConfig(
  dirId: string,
  values: Record<string, string>,
  clearKeys?: string[],
  workspaceId?: string | null,
): Promise<PluginConfigSaveResultDto> {
  return invokeCommand<PluginConfigSaveResultDto>('plugin_runtime_save_config', {
    dirId,
    values,
    clearKeys: clearKeys && clearKeys.length > 0 ? clearKeys : undefined,
    workspaceId: workspaceId ?? undefined,
  });
}

export async function testPluginMcpServer(
  serverId: string,
  workspaceId?: string | null,
): Promise<PluginMcpTestResultDto> {
  return invokeCommand<PluginMcpTestResultDto>('plugin_runtime_test_mcp_server', {
    serverId,
    workspaceId: workspaceId ?? undefined,
  });
}

export async function auditPluginManifest(
  dirId: string,
  workspacePath?: string | null,
): Promise<PluginAuditSummaryDto> {
  return invokeFlatCommand<PluginAuditSummaryDto>('plugin_runtime_audit_manifest', {
    dirId,
    workspacePath: workspacePath ?? null,
  });
}

export type McpAppSurfaceKind = 'aux_pane' | 'global' | 'title' | 'inline';

export interface McpAppEntrypointDto {
  id: string;
  pluginId: string;
  pluginName: string;
  serverName: string;
  toolName: string;
  title: string;
  description?: string | null;
  resourceUri: string;
  surface: McpAppSurfaceKind;
  requiresInput?: boolean;
}

export interface McpAppCspDto {
  connectDomains: string[];
  resourceDomains: string[];
  frameDomains: string[];
  baseUriDomains: string[];
}

export interface McpAppResourcePayload {
  uri: string;
  mimeType: string;
  html: string;
  csp: McpAppCspDto;
  prefersBorder?: boolean;
  serverName: string;
}

export interface PluginCatalogSource {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
}

export interface PluginCatalogEntry {
  id: string;
  sourceId: string;
  sourceName: string;
  name: string;
  displayName: string;
  description: string;
  version?: string | null;
  author?: string | null;
  homepage?: string | null;
  repository?: string | null;
  keywords: string[];
  installKind: 'git' | 'archive' | 'folder';
  installLocation: string;
  gitRef?: string | null;
  subdir?: string | null;
  installed: boolean;
  installedVersion?: string | null;
  updateAvailable: boolean;
  category?: string | null;
  configSchema?: PluginConfigFieldSchema[];
  logoUrl?: string | null;
  logoDataUri?: string | null;
  transport?: 'http' | 'stdio' | 'mixed' | 'none' | string | null;
  capabilities?: string[];
  requiresConfig?: boolean;
  sha256?: string | null;
  downloadSizeBytes?: number | null;
}

export interface PluginCatalogFetchError {
  sourceId: string;
  sourceName: string;
  message: string;
}

export interface PluginCatalogFetchResult {
  sources: PluginCatalogSource[];
  entries: PluginCatalogEntry[];
  errors: PluginCatalogFetchError[];
  offlineFallback?: boolean;
}

export interface ScheduledSidecarStatus {
  namespacedId: string;
  pluginId: string;
  pluginName: string;
  sidecarId: string;
  displayName: string;
  cronExpr: string;
  enabled: boolean;
  lastRunAtMs?: number | null;
  nextRunAtMs?: number | null;
  lastExitCode?: number | null;
  lastError?: string | null;
  runCount: number;
  logPath: string;
}

export async function pluginMcpAppListEntrypoints(
  workspaceId?: string | null,
): Promise<McpAppEntrypointDto[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<McpAppEntrypointDto[]>(
    'plugin_mcp_app_list_entrypoints',
    workspaceId ? { workspaceId } : {},
  );
  return Array.isArray(res) ? res : [];
}

export async function pluginMcpAppReadResource(params: {
  serverName: string;
  uri: string;
  workspaceId?: string | null;
}): Promise<McpAppResourcePayload> {
  return invokeCommand<McpAppResourcePayload>('plugin_mcp_app_read_resource', {
    serverName: params.serverName,
    uri: params.uri,
    workspaceId: params.workspaceId ?? undefined,
  });
}

export async function pluginMcpAppCallTool(params: {
  instanceId: string;
  serverName: string;
  toolName: string;
  arguments?: Record<string, unknown>;
  workspaceId?: string | null;
}): Promise<Record<string, unknown>> {
  return invokeCommand<Record<string, unknown>>('plugin_mcp_app_call_tool', {
    instanceId: params.instanceId,
    serverName: params.serverName,
    toolName: params.toolName,
    arguments: params.arguments ?? {},
    workspaceId: params.workspaceId ?? undefined,
  });
}

export async function pluginCatalogListSources(): Promise<PluginCatalogSource[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<PluginCatalogSource[]>('plugin_catalog_list_sources');
  return Array.isArray(res) ? res : [];
}

export async function pluginCatalogSaveSources(
  sources: PluginCatalogSource[],
): Promise<PluginCatalogSource[]> {
  const res = await invokeCommand<PluginCatalogSource[]>('plugin_catalog_save_sources', {
    sources,
  });
  return Array.isArray(res) ? res : [];
}

export async function pluginCatalogFetch(
  workspaceId?: string | null,
): Promise<PluginCatalogFetchResult> {
  if (!isTauriEnvironment()) return { sources: [], entries: [], errors: [], offlineFallback: false };
  return invokeCommand<PluginCatalogFetchResult>(
    'plugin_catalog_fetch',
    workspaceId ? { workspaceId } : {},
  );
}

export async function pluginCatalogInstall(params: {
  sourceId: string;
  entryId: string;
  workspaceId?: string | null;
}): Promise<PluginRecordDto> {
  return invokeCommand<PluginRecordDto>('plugin_catalog_install', {
    sourceId: params.sourceId,
    entryId: params.entryId,
    workspaceId: params.workspaceId ?? undefined,
  });
}

export async function pluginScheduledSidecarsStatus(
  workspaceId?: string | null,
): Promise<ScheduledSidecarStatus[]> {
  if (!isTauriEnvironment()) return [];
  const res = await invokeCommand<ScheduledSidecarStatus[]>(
    'plugin_scheduled_sidecars_status',
    workspaceId ? { workspaceId } : {},
  );
  return Array.isArray(res) ? res : [];
}

export type PluginExecutionTierDto =
  | 'data'
  | 'declarative'
  | 'sandboxed-ui'
  | 'managed-sidecar'
  | 'trusted-worker';

export interface ManifestSlotV2Dto {
  id: string;
  slot: string;
  title: string;
  component?: string | null;
}

export interface ManifestStatusBarItemV2Dto {
  id: string;
  text: string;
  tooltip?: string | null;
  alignment?: string | null;
}

export interface ManifestKeybindingV2Dto {
  command: string;
  key: string;
  when?: string | null;
}

export interface ManifestTsxComponentV2Dto {
  id: string;
  title: string;
  path: string;
  slot?: string | null;
}

export interface ManifestMcpServerV2Dto {
  id: string;
  transport: string;
  command?: string | null;
  url?: string | null;
}

export interface ManifestSidecarV2Dto {
  id: string;
  command: string;
  args: string[];
  hasWebUi: boolean;
}

export interface ManifestHookV2Dto {
  id: string;
  event: string;
  entrypoint: string;
}

export interface KitePluginManifestV2Dto {
  schemaVersion: number;
  id: string;
  publisher: string;
  name: string;
  version: string;
  description?: string | null;
  executionTier: PluginExecutionTierDto;
  capabilities: string[];
  slots: ManifestSlotV2Dto[];
  statusBarItems: ManifestStatusBarItemV2Dto[];
  keybindings: ManifestKeybindingV2Dto[];
  tsxComponents: ManifestTsxComponentV2Dto[];
  mcpServers: ManifestMcpServerV2Dto[];
  sidecar?: ManifestSidecarV2Dto | null;
  hooks: ManifestHookV2Dto[];
}

export interface ManifestValidationErrorDto {
  field: string;
  code: string;
  message: string;
}

export interface ValidatedManifestV2Dto {
  manifest: KitePluginManifestV2Dto;
  qualifiedId: string;
  canonicalCapabilities: string[];
  consentFingerprint: string;
}

export interface ValidatePluginV2ManifestResponseDto {
  valid: boolean;
  manifest: ValidatedManifestV2Dto | null;
  errors: ManifestValidationErrorDto[];
}

export interface AccessGrowthReportDto {
  requiresReconsent: boolean;
  addedCapabilities: string[];
  removedCapabilities: string[];
  addedNetworkHosts: string[];
  removedNetworkHosts: string[];
}

export interface InspectPluginV2CapabilitiesResponseDto {
  canonicalGranted: string[];
  canonicalRequested: string[];
  consentFingerprint: string;
  accessGrowth: AccessGrowthReportDto;
}

export interface PluginInstallStateDto {
  publisher: string;
  pluginId: string;
  activeHash: string;
  previousHash: string | null;
  installedHashes: string[];
  grantedCapabilities: string[];
  consentFingerprint: string;
}

export interface StageActivateOutcomeDto {
  state: PluginInstallStateDto;
  installDir: string;
  accessGrowth: AccessGrowthReportDto;
}

export async function validatePluginV2Manifest(
  rawJson: string,
): Promise<ValidatePluginV2ManifestResponseDto> {
  return invokeFlatCommand<ValidatePluginV2ManifestResponseDto>('validate_plugin_v2_manifest', {
    rawJson,
  });
}

export async function inspectPluginV2Capabilities(params: {
  pluginId: string;
  grantedCapabilities: string[];
  requestedCapabilities: string[];
}): Promise<InspectPluginV2CapabilitiesResponseDto> {
  return invokeFlatCommand<InspectPluginV2CapabilitiesResponseDto>(
    'inspect_plugin_v2_capabilities',
    {
      pluginId: params.pluginId,
      grantedCapabilities: params.grantedCapabilities,
      requestedCapabilities: params.requestedCapabilities,
    },
  );
}

export async function stageActivatePluginV2(params: {
  publisher: string;
  pluginId: string;
  sourceDir: string;
  requestedCapabilities: string[];
  reconsentGranted: boolean;
}): Promise<StageActivateOutcomeDto> {
  return invokeFlatCommand<StageActivateOutcomeDto>('stage_activate_plugin_v2', {
    publisher: params.publisher,
    pluginId: params.pluginId,
    sourceDir: params.sourceDir,
    requestedCapabilities: params.requestedCapabilities,
    reconsentGranted: params.reconsentGranted,
  });
}

export async function rollbackPluginV2(params: {
  publisher: string;
  pluginId: string;
}): Promise<PluginInstallStateDto> {
  return invokeFlatCommand<PluginInstallStateDto>('rollback_plugin_v2', {
    publisher: params.publisher,
    pluginId: params.pluginId,
  });
}

export async function getPluginV2InstallState(params: {
  publisher: string;
  pluginId: string;
}): Promise<PluginInstallStateDto | null> {
  return invokeFlatCommand<PluginInstallStateDto | null>('get_plugin_v2_install_state', {
    publisher: params.publisher,
    pluginId: params.pluginId,
  });
}
