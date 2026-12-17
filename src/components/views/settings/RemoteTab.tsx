import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './remote-tab.css';
import {
  addRemoteNode,
  configureRemoteGateway,
  configureRemoteTailscale,
  createRemotePairing,
  getRemoteGatewayStatus,
  getRemoteTailscaleStatus,
  listRemoteDevices,
  pairRemoteNode,
  revokeRemoteDevice,
  type MobileUpdateStatus,
  type RemoteBindMode,
  type RemoteConfigSyncDirection,
  type RemoteGatewayStatus,
  type RemoteMemorySyncStatusDto,
  type RemoteNodeBootstrapResult,
  type RemoteNodeConfigSyncResult,
  type RemoteNodeInfo,
  type RemoteNodeStatus,
  type RemotePairedDevice,
  type RemotePairingSession,
  type RemoteTailscaleMode,
  type RemoteTailscaleStatus,
} from '../../../lib/ipc/remote';
import { REMOTE_NODES_LOCAL_SYNC_EVENT, useRemoteNodes } from '../../../hooks/useRemoteNodes';
import { remoteNodeStore, useRemoteMirrorStateIsolated } from '../../../lib/remote/remoteNodeStore';
import { openRemoteWorkspace } from '../../../lib/remoteNodeNav';
import { generateQrSvgData } from '../../../lib/remote/qrSvg';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { CheckIcon, CopyIcon, RefreshCwIcon } from './icons';
import { RemoteSyncControlsCard } from './RemoteSyncControlsCard';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';
const DEFAULT_MOBILE_UPDATE: MobileUpdateStatus = {
  available: false,
  feedDir: '',
  versionName: null,
  versionCode: null,
  filename: null,
  sha256: null,
  sizeBytes: null,
  releaseNotes: null,
  publishedAtUnixMs: null,
  downloadPath: '/mobile/app/latest.apk',
};

const DEFAULT_TAILSCALE_STATUS: RemoteTailscaleStatus = {
  installed: false,
  cliPath: null,
  backendState: 'NotInstalled',
  running: false,
  ipv4: null,
  dnsName: null,
  magicDnsSuffix: null,
  funnelCapable: false,
  configuredMode: 'off',
  activeMode: 'off',
  httpsUrl: null,
  directIpUrl: null,
  approvalUrl: null,
  lastError: null,
};

const DEFAULT_GATEWAY_STATUS: RemoteGatewayStatus = {
  enabled: false,
  running: false,
  port: 17420,
  bindMode: 'lan',
  autoStart: false,
  publicUrl: null,
  tailscaleMode: 'off',
  connectedClients: 0,
  mobileUpdate: DEFAULT_MOBILE_UPDATE,
};

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatPlatformLabel(platform: string, locale?: AppLocale): string {
  const normalized = platform.trim().toLowerCase();
  if (normalized === 'android') return 'Android';
  if (normalized === 'ios') return 'iOS';
  if (normalized === 'web') return 'Web';
  return platform || translate(settingsRuntimeMessages, 'remoteDeviceFallback', undefined, locale);
}

function formatLocaleDateTime(unixMs: number, locale?: AppLocale): string {
  try {
    const tag = locale === 'es' ? 'es-ES' : 'en-US';
    return new Intl.DateTimeFormat(tag, { dateStyle: 'short', timeStyle: 'short' }).format(
      new Date(unixMs)
    );
  } catch (err) {
    console.warn('[RemoteTab] Failed to format timestamp:', err);
    return new Date(unixMs).toLocaleString();
  }
}

function formatLastSeen(unixMs: number, locale?: AppLocale): string {
  if (!Number.isFinite(unixMs) || unixMs <= 0) {
    return translate(settingsRuntimeMessages, 'remoteJustPaired', undefined, locale);
  }
  return formatLocaleDateTime(unixMs, locale);
}

function formatPublishedAt(unixMs: number | null | undefined, locale?: AppLocale): string | null {
  if (unixMs == null || !Number.isFinite(unixMs) || unixMs <= 0) return null;
  return formatLocaleDateTime(unixMs, locale);
}

function formatMemorySyncTimestamp(
  unixTs: number | null | undefined,
  locale?: AppLocale
): string {
  if (unixTs == null || !Number.isFinite(unixTs) || unixTs <= 0) {
    return translate(settingsRuntimeMessages, 'remoteNodesMemorySyncNever', undefined, locale);
  }
  const unixMs = unixTs < 1_000_000_000_000 ? unixTs * 1000 : unixTs;
  return formatLocaleDateTime(unixMs, locale);
}

function sanitizeRemoteMemoryBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  const withoutQuery = trimmed.split(/[?#]/)[0]?.trim() ?? '';
  const schemeIdx = withoutQuery.indexOf('://');
  let clean = withoutQuery;
  if (schemeIdx >= 0) {
    const scheme = withoutQuery.slice(0, schemeIdx + 3);
    const rest = withoutQuery.slice(schemeIdx + 3);
    const slashIdx = rest.indexOf('/');
    const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    const pathTail = slashIdx >= 0 ? rest.slice(slashIdx) : '';
    const atIdx = authority.lastIndexOf('@');
    const cleanAuthority = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
    clean = `${scheme}${cleanAuthority}${pathTail}`;
  }
  clean = clean.replace(/\/+$/, '');
  return clean || 'https://<your-remote-node>';
}

function buildFallbackRemoteMemoryMcpSnippet(baseUrl: string): string {
  const cleanBase = sanitizeRemoteMemoryBaseUrl(baseUrl);
  return JSON.stringify(
    {
      mcpServers: {
        'kite-memory-remote': {
          type: 'http',
          url: `${cleanBase}/mcp/memory`,
          headers: {
            Authorization: 'Bearer <YOUR_PAIRED_DEVICE_TOKEN>',
          },
        },
      },
    },
    null,
    2
  );
}

function formatBytes(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatSha256Preview(sha256: string | null | undefined): string | null {
  const trimmed = sha256?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 12)}…${trimmed.slice(-6)}`;
}

function formatMobileVersion(update: MobileUpdateStatus): string | null {
  const version = update.versionName?.trim();
  const code = update.versionCode;
  if (version && code != null) return `v${version} (build ${code})`;
  if (version) return `v${version}`;
  if (code != null) return `Build ${code}`;
  return null;
}

function formatTailscaleBadge(
  ts: RemoteTailscaleStatus,
  locale?: AppLocale
): {
  label: string;
  tone: 'running' | 'warning' | 'neutral';
} {
  if (!ts.installed) {
    return { label: translate(settingsRuntimeMessages, 'remoteTsNotInstalled', undefined, locale), tone: 'warning' };
  }
  if (!ts.running) {
    return { label: translate(settingsRuntimeMessages, 'remoteTsPendingLogin', undefined, locale), tone: 'warning' };
  }
  if (ts.activeMode === 'funnel') {
    return { label: translate(settingsRuntimeMessages, 'remoteTsFunnelPublic', undefined, locale), tone: 'running' };
  }
  if (ts.activeMode === 'serve') {
    return { label: translate(settingsRuntimeMessages, 'remoteTsServeHttps', undefined, locale), tone: 'running' };
  }
  return { label: translate(settingsRuntimeMessages, 'remoteTsPrivateVpn', undefined, locale), tone: 'running' };
}

function formatRemoteNodeBadge(
  status: RemoteNodeStatus,
  locale?: AppLocale
): { label: string; tone: 'running' | 'warning' | 'failed' | 'accent' | 'neutral' } {
  if (status === 'connected') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteNodesStatusConnected', undefined, locale),
      tone: 'running',
    };
  }
  if (status === 'reconnecting') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteNodesStatusReconnecting', undefined, locale),
      tone: 'warning',
    };
  }
  if (status === 'connecting') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteNodesStatusConnecting', undefined, locale),
      tone: 'accent',
    };
  }
  if (status === 'error') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteNodesStatusError', undefined, locale),
      tone: 'failed',
    };
  }
  return {
    label: translate(settingsRuntimeMessages, 'remoteNodesStatusDisconnected', undefined, locale),
    tone: 'neutral',
  };
}

function summarizeConfigSyncResult(result: RemoteNodeConfigSyncResult): {
  agents: number;
  playbooks: number;
  campaigns: number;
  preferences: number;
} {
  const local = result.localApplied;
  const remote = result.remoteApplied;
  return {
    agents:
      (local?.agentsAdded ?? 0) +
      (local?.agentsUpdated ?? 0) +
      (remote?.agentsAdded ?? 0) +
      (remote?.agentsUpdated ?? 0),
    playbooks:
      (local?.playbooksAdded ?? 0) +
      (local?.playbooksUpdated ?? 0) +
      (remote?.playbooksAdded ?? 0) +
      (remote?.playbooksUpdated ?? 0),
    campaigns:
      (local?.campaignsAdded ?? 0) +
      (local?.campaignsUpdated ?? 0) +
      (remote?.campaignsAdded ?? 0) +
      (remote?.campaignsUpdated ?? 0),
    preferences: (local?.preferencesUpdated ?? 0) + (remote?.preferencesUpdated ?? 0),
  };
}

function formatSyncDirectionLabel(
  direction: RemoteConfigSyncDirection,
  locale?: AppLocale
): string {
  if (direction === 'push') {
    return translate(settingsRuntimeMessages, 'remoteNodesSyncPushBtn', undefined, locale);
  }
  if (direction === 'pull') {
    return translate(settingsRuntimeMessages, 'remoteNodesSyncPullBtn', undefined, locale);
  }
  return translate(settingsRuntimeMessages, 'remoteNodesSyncMergeBtn', undefined, locale);
}

type RemoteNodeWithPolicy = RemoteNodeInfo & {
  allowAutomations?: boolean;
  hostProfile?: (NonNullable<RemoteNodeInfo['hostProfile']> & {
    automationsEnabled?: boolean;
  }) | null;
};

function dispatchRemoteNodeUpsert(node: RemoteNodeInfo): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(REMOTE_NODES_LOCAL_SYNC_EVENT, {
      detail: { upsertNode: node },
    })
  );
}

export const RemoteTab: React.FC = () => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const [status, setStatus] = useState<RemoteGatewayStatus>(DEFAULT_GATEWAY_STATUS);
  const [devices, setDevices] = useState<RemotePairedDevice[]>([]);
  const [bindMode, setBindMode] = useState<RemoteBindMode>('lan');
  const [portInput, setPortInput] = useState<string>('17420');
  const [publicUrlInput, setPublicUrlInput] = useState<string>('');
  const [tailscaleOverride, setTailscaleOverride] = useState<RemoteTailscaleStatus | null>(null);
  const [tailscaleBusy, setTailscaleBusy] = useState<boolean>(false);
  const [tailscaleError, setTailscaleError] = useState<string | null>(null);
  const [publicUrlSavedNotice, setPublicUrlSavedNotice] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);
  const [pairing, setPairing] = useState<RemotePairingSession | null>(null);
  const [pairingLoading, setPairingLoading] = useState<boolean>(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
  const [pairedNotice, setPairedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const {
    nodes: remoteNodes,
    loading: remoteNodesLoading,
    error: remoteNodesHookError,
    busyNodeId: nodeBusyId,
    busyAction: nodeBusyAction,
    lastSyncByNodeId,
    contextMirrorByNode,
    contextMirrorSyncingByNode,
    contextMirrorErrorByNode,
    refresh: refreshRemoteNodes,
    connect: connectRemoteNodeFromHook,
    disconnect: disconnectRemoteNodeFromHook,
    remove: removeRemoteNodeFromHook,
    setAutoConnect: setRemoteNodeAutoConnectFromHook,
    setPolicy: setRemoteNodePolicyFromHook,
    syncConfig: syncRemoteNodeConfigFromHook,
    pushContextMirror: pushContextMirrorFromHook,
  } = useRemoteNodes() as ReturnType<typeof useRemoteNodes> & {
    setPolicy?: (nodeId: string, allowAutomations: boolean) => Promise<RemoteNodeInfo | null>;
  };
  const {
    memorySyncByNode,
    memorySyncingByNode,
    memorySyncErrorByNode,
  } = useRemoteMirrorStateIsolated();
  const memorySyncFetchStatusRef = useRef<Map<string, string>>(new Map());
  const [remoteNodesError, setRemoteNodesError] = useState<string | null>(null);
  const [nodeBootstrapById, setNodeBootstrapById] = useState<Record<string, RemoteNodeBootstrapResult>>({});
  const [nodeFormOpen, setNodeFormOpen] = useState<boolean>(false);
  const [nodeAuthMode, setNodeAuthMode] = useState<'pair' | 'token'>('pair');
  const [nodeNameInput, setNodeNameInput] = useState<string>('');
  const [nodeBaseUrlInput, setNodeBaseUrlInput] = useState<string>('');
  const [nodePairingUriInput, setNodePairingUriInput] = useState<string>('');
  const [nodeCodeInput, setNodeCodeInput] = useState<string>('');
  const [nodeSecretInput, setNodeSecretInput] = useState<string>('');
  const [nodeTokenInput, setNodeTokenInput] = useState<string>('');
  const [nodeFormSubmitting, setNodeFormSubmitting] = useState<boolean>(false);
  const [syncingDirection, setSyncingDirection] = useState<RemoteConfigSyncDirection | null>(null);

  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const publicUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pairedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousDeviceIdsRef = useRef<Set<string>>(new Set());
  const pairingRef = useRef<RemotePairingSession | null>(null);
  pairingRef.current = pairing;

  const applyStatusSnapshot = useCallback((next: RemoteGatewayStatus, syncInputs = true) => {
    setStatus(next);
    if (next.tailscale) {
      setTailscaleOverride(next.tailscale);
    }
    if (syncInputs) {
      setBindMode(next.bindMode);
      setPortInput(String(next.port));
      setPublicUrlInput(next.publicUrl ?? '');
    }
  }, []);

  const loadSnapshot = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoading(true);
      }
      try {
        const [gatewayRes, devicesRes] = await Promise.all([
          getRemoteGatewayStatus(),
          listRemoteDevices(),
        ]);
        const prevIds = previousDeviceIdsRef.current;
        const newlyPaired = devicesRes.find((d) => !prevIds.has(d.id));
        previousDeviceIdsRef.current = new Set(devicesRes.map((d) => d.id));

        if (silent && pairingRef.current && gatewayRes.pairingActive === false && newlyPaired) {
          setPairing(null);
          setPairedNotice(
            translate(settingsRuntimeMessages, 'remoteDevicePairedSuccess', { name: newlyPaired.name })
          );
          if (pairedTimerRef.current) clearTimeout(pairedTimerRef.current);
          pairedTimerRef.current = setTimeout(() => setPairedNotice(null), 5000);
        }

        applyStatusSnapshot(gatewayRes, !silent);
        setDevices(devicesRes);
        setError(null);
      } catch (err) {
        console.warn('[RemoteTab] Failed to load remote gateway snapshot:', err);
        if (!silent) {
          setError(
            extractErrorMessage(
              err,
              translate(settingsRuntimeMessages, 'remoteStatusLoadError')
            )
          );
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [applyStatusSnapshot]
  );

  useEffect(() => {
    void loadSnapshot();
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      if (publicUrlTimerRef.current) clearTimeout(publicUrlTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (pairedTimerRef.current) clearTimeout(pairedTimerRef.current);
    };
  }, [loadSnapshot]);

  useEffect(() => {
    setRemoteNodesError(remoteNodesHookError);
  }, [remoteNodesHookError]);

  const loadRemoteNodes = useCallback(async () => {
    setRemoteNodesError(null);
    await refreshRemoteNodes();
  }, [refreshRemoteNodes]);

  const isActive = status.running ?? status.enabled;

  useEffect(() => {
    if (!isActive && !pairing) return;
    const poll = setInterval(() => {
      void loadSnapshot({ silent: true });
    }, 3000);
    return () => clearInterval(poll);
  }, [isActive, pairing, loadSnapshot]);

  useEffect(() => {
    if (!pairing) {
      setRemainingSeconds(0);
      return;
    }
    const updateRemaining = () => {
      const diffSec = Math.max(
        0,
        Math.ceil((pairing.expiresAtUnixMs - Date.now()) / 1000)
      );
      setRemainingSeconds(diffSec);
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [pairing]);

  const updateGatewayConfig = useCallback(
    async (
      patch: Parameters<typeof configureRemoteGateway>[0],
      fallbackError: string,
      notifySaved = false
    ) => {
      if (saving || loading) return;
      setSaving(true);
      setError(null);
      try {
        const updated = await configureRemoteGateway(patch);
        applyStatusSnapshot(updated);
        if (notifySaved) {
          setSavedNotice(true);
          if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
          savedTimerRef.current = setTimeout(() => setSavedNotice(false), 2500);
        }
      } catch (err) {
        console.warn('[RemoteTab] Failed to configure remote gateway:', err);
        setError(extractErrorMessage(err, fallbackError));
      } finally {
        setSaving(false);
      }
    },
    [applyStatusSnapshot, loading, saving]
  );

  const handleToggleEnabled = () => {
    const nextEnabled = !status.enabled;
    if (!nextEnabled) {
      setPairing(null);
      setPairedNotice(null);
    }
    void updateGatewayConfig(
      { enabled: nextEnabled },
      t('remoteToggleError')
    );
  };

  const handleToggleAutoStart = () =>
    void updateGatewayConfig({ autoStart: !status.autoStart }, t('remoteAutoStartError'));

  const handleSaveNetworkConfig = () => {
    if (saving || loading) return;
    const parsedPort = Number(portInput);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      setError(t('remotePortValidationError'));
      return;
    }
    void updateGatewayConfig(
      { port: parsedPort, bindMode, autoStart: status.autoStart },
      t('remoteNetworkSaveError'),
      true
    );
  };

  const handleRefreshTailscale = async () => {
    if (tailscaleBusy || loading) return;
    setTailscaleBusy(true);
    setTailscaleError(null);
    try {
      const probed = await getRemoteTailscaleStatus(true);
      setTailscaleOverride(probed);
      await loadSnapshot({ silent: true });
    } catch (err) {
      setTailscaleError(extractErrorMessage(err, t('remoteTailscaleCheckError')));
    } finally {
      setTailscaleBusy(false);
    }
  };

  const handleSelectTailscaleMode = async (nextMode: RemoteTailscaleMode) => {
    if (tailscaleBusy || saving || loading) return;
    const currentMode = (tailscaleOverride ?? status.tailscale)?.activeMode ?? status.tailscaleMode ?? 'off';
    if (nextMode === currentMode) return;
    setTailscaleBusy(true);
    setTailscaleError(null);
    try {
      const updated = await configureRemoteTailscale(nextMode);
      applyStatusSnapshot(updated, false);
    } catch (err) {
      setTailscaleError(extractErrorMessage(err, t('remoteTailscaleModeError')));
      try {
        setTailscaleOverride(await getRemoteTailscaleStatus(true));
      } catch {
        // Best effort refresh to capture approvalUrl if CLI emitted one
      }
    } finally {
      setTailscaleBusy(false);
    }
  };

  const handleSavePublicUrl = async () => {
    if (saving || loading || tailscaleBusy) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await configureRemoteGateway({ publicUrl: publicUrlInput.trim() });
      applyStatusSnapshot(updated, true);
      setPublicUrlSavedNotice(true);
      if (publicUrlTimerRef.current) clearTimeout(publicUrlTimerRef.current);
      publicUrlTimerRef.current = setTimeout(() => setPublicUrlSavedNotice(false), 2500);
    } catch (err) {
      setError(extractErrorMessage(err, t('remotePublicUrlSaveError')));
    } finally {
      setSaving(false);
    }
  };

  const tailscale = tailscaleOverride ?? status.tailscale ?? DEFAULT_TAILSCALE_STATUS;
  const tailscaleBadge = formatTailscaleBadge(tailscale, locale);
  const selectedTailscaleMode: RemoteTailscaleMode =
    tailscale.activeMode !== 'off'
      ? tailscale.activeMode
      : status.tailscaleMode ?? tailscale.configuredMode ?? 'off';

  const handleGeneratePairing = async () => {
    if (pairingLoading || loading || saving) return;
    setPairingLoading(true);
    setPairedNotice(null);
    setError(null);
    try {
      if (!isActive) {
        const updated = await configureRemoteGateway({ enabled: true });
        applyStatusSnapshot(updated);
        if (updated.running === false || updated.enabled === false) {
          throw new Error(updated.lastError || t('remotePairingStartError'));
        }
      }
      setPairing(await createRemotePairing());
    } catch (err) {
      console.warn('[RemoteTab] Failed to create pairing QR session:', err);
      setError(extractErrorMessage(err, t('remotePairingCreateError')));
    } finally {
      setPairingLoading(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    if (revokingId) return;
    setRevokingId(deviceId);
    setError(null);
    try {
      setDevices(await revokeRemoteDevice(deviceId));
      try {
        applyStatusSnapshot(await getRemoteGatewayStatus());
      } catch (statusErr) {
        console.warn('[RemoteTab] Failed to refresh gateway status after revoke:', statusErr);
      }
    } catch (err) {
      console.warn('[RemoteTab] Failed to revoke remote device:', err);
      setError(extractErrorMessage(err, t('remoteRevokeError')));
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopyValue = async (value: string, targetKey = value) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopiedTarget(targetKey);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedTarget(null), 2000);
    } catch (err) {
      console.warn('[RemoteTab] Clipboard copy failed:', err);
      setError(t('remoteCopyError'));
    }
  };

  useEffect(() => {
    for (const node of remoteNodes) {
      const prevStatus = memorySyncFetchStatusRef.current.get(node.id);
      if (prevStatus !== node.status) {
        memorySyncFetchStatusRef.current.set(node.id, node.status);
        void remoteNodeStore.refreshMemorySyncStatus(node.id);
      }
    }
  }, [remoteNodes]);

  const handleCopyRemoteMemoryMcpConfig = async (
    node: RemoteNodeInfo,
    memoryStatus: RemoteMemorySyncStatusDto | null
  ) => {
    let snippetJson = memoryStatus?.remoteEndpointSnippet?.mcpConfigJson?.trim() || '';
    if (!snippetJson) {
      const refreshed = await remoteNodeStore.refreshMemorySyncStatus(node.id);
      snippetJson = refreshed?.remoteEndpointSnippet?.mcpConfigJson?.trim() || '';
    }
    if (!snippetJson) {
      snippetJson = buildFallbackRemoteMemoryMcpSnippet(node.baseUrl);
    }
    await handleCopyValue(snippetJson, `memory-mcp:${node.id}`);
  };

  const resetRemoteNodeForm = useCallback(() => {
    setNodeNameInput('');
    setNodeBaseUrlInput('');
    setNodePairingUriInput('');
    setNodeCodeInput('');
    setNodeSecretInput('');
    setNodeTokenInput('');
    setNodeFormOpen(false);
  }, []);

  const handleSubmitRemoteNode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (nodeFormSubmitting) return;
    setRemoteNodesError(null);

    const name = nodeNameInput.trim();
    const baseUrl = nodeBaseUrlInput.trim();

    if (nodeAuthMode === 'pair') {
      const pairingUri = nodePairingUriInput.trim();
      const code = nodeCodeInput.trim();
      const secret = nodeSecretInput.trim();
      if (!pairingUri && (!baseUrl || !code || !secret)) {
        setRemoteNodesError(t('remoteNodesPairValidationError'));
        return;
      }

      setNodeFormSubmitting(true);
      try {
        const added = await pairRemoteNode({
          name: name || undefined,
          pairingUri: pairingUri || undefined,
          baseUrl: baseUrl || undefined,
          code: code || undefined,
          secret: secret || undefined,
        });
        dispatchRemoteNodeUpsert(added);
        resetRemoteNodeForm();
      } catch (err) {
        console.warn('[RemoteTab] Failed to pair remote node:', err);
        setRemoteNodesError(extractErrorMessage(err, t('remoteNodesPairError')));
      } finally {
        setNodeFormSubmitting(false);
      }
      return;
    }

    const deviceToken = nodeTokenInput.trim();
    if (!name || !baseUrl || !deviceToken) {
      setRemoteNodesError(t('remoteNodesTokenValidationError'));
      return;
    }

    setNodeFormSubmitting(true);
    try {
      const added = await addRemoteNode({ name, baseUrl, deviceToken });
      dispatchRemoteNodeUpsert(added);
      resetRemoteNodeForm();
    } catch (err) {
      console.warn('[RemoteTab] Failed to add remote node:', err);
      setRemoteNodesError(extractErrorMessage(err, t('remoteNodesAddError')));
    } finally {
      setNodeFormSubmitting(false);
    }
  };

  const handleConnectRemoteNode = async (nodeId: string) => {
    if (nodeBusyId) return;
    setRemoteNodesError(null);
    const result = await connectRemoteNodeFromHook(nodeId);
    if (result) {
      setNodeBootstrapById((prev) => ({ ...prev, [nodeId]: result }));
    }
  };

  const handleDisconnectRemoteNode = async (nodeId: string) => {
    if (nodeBusyId) return;
    setRemoteNodesError(null);
    const updated = await disconnectRemoteNodeFromHook(nodeId);
    if (updated) {
      setNodeBootstrapById((prev) => {
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });
    }
  };

  const handleRemoveRemoteNode = async (nodeId: string) => {
    if (nodeBusyId) return;
    setRemoteNodesError(null);
    await removeRemoteNodeFromHook(nodeId);
    setNodeBootstrapById((prev) => {
      if (!(nodeId in prev)) return prev;
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
  };

  const handleToggleAutoConnectRemoteNode = async (nodeId: string, nextEnabled: boolean) => {
    if (nodeBusyId) return;
    setRemoteNodesError(null);
    await setRemoteNodeAutoConnectFromHook(nodeId, nextEnabled);
  };

  const handleToggleAllowAutomationsRemoteNode = async (nodeId: string, nextAllowed: boolean) => {
    if (nodeBusyId || !setRemoteNodePolicyFromHook) return;
    setRemoteNodesError(null);
    await setRemoteNodePolicyFromHook(nodeId, nextAllowed);
  };

  const handleSyncRemoteNodeConfig = async (
    nodeId: string,
    direction: RemoteConfigSyncDirection
  ) => {
    if (nodeBusyId) return;
    setRemoteNodesError(null);
    setSyncingDirection(direction);
    try {
      await syncRemoteNodeConfigFromHook(nodeId, direction);
    } finally {
      setSyncingDirection(null);
    }
  };

  const qrRenderState = useMemo(() => {
    if (!pairing?.uri) return { qr: null, qrError: null };
    try {
      return { qr: generateQrSvgData(pairing.uri), qrError: null };
    } catch (err) {
      console.warn('[RemoteTab] Failed to encode pairing URI into QR:', err);
      return {
        qr: null,
        qrError: extractErrorMessage(err, t('remoteQrEncodeError')),
      };
    }
  }, [pairing, t]);

  const candidateUrls = useMemo(() => {
    if (!pairing) return [];
    if (Array.isArray(pairing.candidateUrls) && pairing.candidateUrls.length > 0) {
      return pairing.candidateUrls;
    }
    return (pairing.hosts ?? []).map((host) => `http://${host}:${pairing.port}`);
  }, [pairing]);

  const statusCandidateUrls = useMemo(() => {
    if (Array.isArray(status.candidateUrls) && status.candidateUrls.length > 0) {
      return status.candidateUrls;
    }
    return (status.candidateHosts ?? []).map((host) => `http://${host}:${status.port}`);
  }, [status]);

  const clientsCount = status.connectedClients ?? 0;
  const clientsLabel =
    clientsCount === 1
      ? t('remoteClientsOne')
      : t('remoteClientsMany', { count: clientsCount });

  const emuPairCommand = pairing ? `npm run emu:pair "${pairing.uri}"` : '';

  const mobileUpdate = status.mobileUpdate;
  const mobileUpdateAvailable = Boolean(mobileUpdate?.available);
  const mobileFeedDir = mobileUpdate?.feedDir?.trim() ?? '';
  const mobileDownloadPath = mobileUpdate?.downloadPath?.trim() ?? '';
  const mobileVersionLabel = mobileUpdate ? formatMobileVersion(mobileUpdate) : null;
  const mobileSizeLabel = mobileUpdate ? formatBytes(mobileUpdate.sizeBytes) : null;
  const mobileShaPreview = mobileUpdate ? formatSha256Preview(mobileUpdate.sha256) : null;
  const mobilePublishedLabel = mobileUpdate
    ? formatPublishedAt(mobileUpdate.publishedAtUnixMs, locale)
    : null;
  const mobileReleaseNotes = mobileUpdate?.releaseNotes?.trim() || null;
  const mobileMetaParts = [
    mobileVersionLabel,
    mobileUpdate?.filename?.trim() || null,
    mobileSizeLabel,
    mobilePublishedLabel ? t('remotePublishedLabel', { date: mobilePublishedLabel }) : null,
  ].filter((part): part is string => Boolean(part));

  return (
    <>
      {error && (
        <div className="remote-tab__alert" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="ghost-button remote-tab__alert-dismiss"
            onClick={() => setError(null)}
          >
            {t('commonDismiss')}
          </button>
        </div>
      )}

      {pairedNotice && (
        <div className="remote-tab__success" role="status">
          <span>{pairedNotice}</span>
          <button
            type="button"
            className="ghost-button remote-tab__alert-dismiss"
            onClick={() => setPairedNotice(null)}
          >
            {t('commonHide')}
          </button>
        </div>
      )}
      <RemoteSyncControlsCard />
      <section className="settings-group" aria-labelledby="remote-gateway-status-heading">
        <h2 id="remote-gateway-status-heading" className="settings-group__title">{t('remoteGatewayTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <span>{t('remoteServerStatusTitle')}</span>
                <span className="settings-badge" data-tone={isActive ? 'running' : 'warning'}>
                  {isActive ? t('remoteStatusActive') : t('remoteStatusStopped')}
                </span>
              </h3>
              <p>
                {isActive
                  ? t('remoteRunningSummary', {
                      port: status.port,
                      clients: clientsLabel,
                      host: status.hostName ? ` · ${status.hostName}` : '',
                    })
                  : t('remoteStoppedSummary', { port: status.port, clients: clientsLabel })}
              </p>
              {status.lastError && <p data-tone="failed">{status.lastError}</p>}
            </div>
            <div className="settings-row__control">
              <button type="button" role="switch" aria-checked={status.enabled} aria-label={t('remoteEnableGatewayAria')} className="ui-switch" disabled={saving || loading} onClick={handleToggleEnabled}>
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          {isActive && statusCandidateUrls.length > 0 && (
            <div className="remote-tab__status-urls">
              <h4 className="remote-tab__urls-title">{t('remoteListeningUrlsTitle')}</h4>
              {statusCandidateUrls.map((url) => (
                <div key={url} className="remote-tab__url-row">
                  <code className="remote-tab__url">{url}</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue(url)}
                  >
                    {copiedTarget === url ? t('commonCopied') : t('commonCopy')}
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('remoteAutoStartTitle')}</h3>
              <p>{t('remoteAutoStartDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button type="button" role="switch" aria-checked={status.autoStart} aria-label={t('remoteAutoStartAria')} className="ui-switch" disabled={saving || loading} onClick={handleToggleAutoStart}>
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-network-heading">
        <h2 id="remote-network-heading" className="settings-group__title">{t('remoteNetworkTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('remoteListenModeTitle')}</h3>
              <p>{t('remoteListenModeDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('remoteListenModeAria')} className="ui-segmented">
                <button type="button" aria-pressed={bindMode === 'lan'} className="ui-segmented__item" disabled={saving || loading} onClick={() => setBindMode('lan')}>
                  {bindMode === 'lan' && <SegmentedIndicator group="settings-remote-bind-mode" />}
                  <span>{t('remoteBindLan')}</span>
                </button>
                <button type="button" aria-pressed={bindMode === 'loopback'} className="ui-segmented__item" disabled={saving || loading} onClick={() => setBindMode('loopback')}>
                  {bindMode === 'loopback' && <SegmentedIndicator group="settings-remote-bind-mode" />}
                  <span>{t('remoteBindLoopback')}</span>
                </button>
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <label htmlFor="remote-gateway-port">{t('remoteTcpPortLabel')}</label>
              </h3>
              <p>{t('remoteTcpPortDesc')}</p>
            </div>
            <div className="settings-row__control">
              <div className="remote-tab__port-actions">
                <input
                  id="remote-gateway-port"
                  type="number"
                  min={1024}
                  max={65535}
                  className="ui-field remote-tab__port-input"
                  value={portInput}
                  disabled={saving || loading}
                  onChange={(e) => setPortInput(e.target.value)}
                />
                <button
                  type="button"
                  className="primary-button remote-tab__btn"
                  disabled={saving || loading}
                  onClick={handleSaveNetworkConfig}
                >
                  {t('remoteSaveSettings')}
                </button>
                {savedNotice && <span className="remote-tab__save-feedback">{t('commonSaved')}</span>}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-tailscale-heading">
        <div className="remote-tab__group-head">
          <h2 id="remote-tailscale-heading" className="settings-group__title">
            {t('remoteExternalAccessTitle')}
          </h2>
          <button
            type="button"
            className="secondary-button remote-tab__copy-btn"
            disabled={tailscaleBusy || loading}
            onClick={() => void handleRefreshTailscale()}
          >
            {tailscaleBusy ? t('remoteChecking') : t('remoteCheck')}
          </button>
        </div>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <span>{t('remoteTailscaleTunnelTitle')}</span>
                <span className="settings-badge" data-tone={tailscaleBadge.tone}>
                  {tailscaleBadge.label}
                </span>
              </h3>
              <p>
                {!tailscale.installed
                  ? t('remoteTailscaleNotInstalledDesc')
                  : !tailscale.running
                    ? t('remoteTailscalePendingDesc', { state: tailscale.backendState })
                    : [
                        tailscale.ipv4 ? `IP: ${tailscale.ipv4}` : null,
                        tailscale.dnsName ? `Host: ${tailscale.dnsName}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || t('remoteTailscaleConnectedFallback')}
              </p>
            </div>
            {tailscale.installed && tailscale.running && (
              <div className="settings-row__control">
                <fieldset aria-label={t('remoteTailscaleModeAria')} className="ui-segmented">
                  <button
                    type="button"
                    aria-pressed={selectedTailscaleMode === 'off'}
                    className="ui-segmented__item"
                    disabled={tailscaleBusy || saving || loading}
                    onClick={() => void handleSelectTailscaleMode('off')}
                  >
                    {selectedTailscaleMode === 'off' && (
                      <SegmentedIndicator group="settings-remote-tailscale-mode" />
                    )}
                    <span>{t('remoteTailscaleModeOff')}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={selectedTailscaleMode === 'serve'}
                    className="ui-segmented__item"
                    disabled={tailscaleBusy || saving || loading}
                    onClick={() => void handleSelectTailscaleMode('serve')}
                  >
                    {selectedTailscaleMode === 'serve' && (
                      <SegmentedIndicator group="settings-remote-tailscale-mode" />
                    )}
                    <span>{t('remoteTailscaleModeServe')}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={selectedTailscaleMode === 'funnel'}
                    className="ui-segmented__item"
                    disabled={tailscaleBusy || saving || loading}
                    onClick={() => void handleSelectTailscaleMode('funnel')}
                  >
                    {selectedTailscaleMode === 'funnel' && (
                      <SegmentedIndicator group="settings-remote-tailscale-mode" />
                    )}
                    <span>{t('remoteTailscaleModeFunnel')}</span>
                  </button>
                </fieldset>
              </div>
            )}
          </div>

          <div className="remote-tab__tailscale-details">
            {!tailscale.installed && (
              <div className="remote-tab__urls">
                <h4 className="remote-tab__urls-title">{t('remoteTailscaleInstallTitle')}</h4>
                <div className="remote-tab__url-row">
                  <code className="remote-tab__url">winget install Tailscale.Tailscale</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue('winget install Tailscale.Tailscale')}
                  >
                    {copiedTarget === 'winget install Tailscale.Tailscale' ? t('commonCopied') : t('commonCopy')}
                  </button>
                </div>
              </div>
            )}

            {tailscale.installed && tailscale.running && tailscale.httpsUrl && (
              <div className="remote-tab__urls">
                <h4 className="remote-tab__urls-title">{t('remoteTailscaleHttpsTitle')}</h4>
                <div className="remote-tab__url-row">
                  <code className="remote-tab__url">{tailscale.httpsUrl}</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue(tailscale.httpsUrl!)}
                  >
                    {copiedTarget === tailscale.httpsUrl ? t('commonCopied') : t('commonCopy')}
                  </button>
                </div>
              </div>
            )}

            {tailscale.installed && tailscale.running && (
              <p className="remote-tab__hint">
                {t('remoteTailscaleFunnelHint')}
              </p>
            )}

            {tailscale.approvalUrl && (
              <div className="remote-tab__callout" data-tone="warning">
                <p className="remote-tab__hint">
                  {t('remoteTailscaleApprovalHint')}
                </p>
                <div className="remote-tab__url-row">
                  <code className="remote-tab__url">{tailscale.approvalUrl}</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue(tailscale.approvalUrl!)}
                  >
                    {copiedTarget === tailscale.approvalUrl ? t('remoteLinkCopied') : t('remoteCopyLink')}
                  </button>
                </div>
              </div>
            )}

            {(tailscaleError || tailscale.lastError) && (
              <p className="remote-tab__hint" data-tone="failed">
                {tailscaleError || tailscale.lastError}
              </p>
            )}
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <label htmlFor="remote-public-url">{t('remotePublicUrlLabel')}</label>
              </h3>
              <p>{t('remotePublicUrlDesc')}</p>
            </div>
            <div className="settings-row__control">
              <div className="remote-tab__public-url-actions">
                <input
                  id="remote-public-url"
                  type="url"
                  className="ui-field remote-tab__public-url-input"
                  placeholder={t('remotePublicUrlPlaceholder')}
                  value={publicUrlInput}
                  disabled={saving || loading || tailscaleBusy}
                  onChange={(e) => setPublicUrlInput(e.target.value)}
                />
                <button
                  type="button"
                  className="secondary-button remote-tab__btn"
                  disabled={saving || loading || tailscaleBusy}
                  onClick={() => void handleSavePublicUrl()}
                >
                  {t('remoteSaveUrl')}
                </button>
                {publicUrlSavedNotice && (
                  <span className="remote-tab__save-feedback">{t('commonSaved')}</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-pairing-heading">
        <h2 id="remote-pairing-heading" className="settings-group__title">
          {t('remotePairingTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('remoteQrTitle')}</h3>
              <p>{t('remoteQrDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                className="primary-button remote-tab__btn"
                disabled={pairingLoading || loading}
                onClick={handleGeneratePairing}
              >
                {pairingLoading ? t('remoteGenerating') : t('remoteGenerateQr')}
              </button>
            </div>
          </div>

          {pairing && (
            <div className="remote-tab__pairing-panel">
              {qrRenderState.qr ? (
                <div className="remote-tab__qr-col">
                  <div
                    className="remote-tab__qr-frame"
                    data-expired={remainingSeconds <= 0 ? 'true' : 'false'}
                  >
                    <svg
                      role="img"
                      aria-label={t('remoteQrAria')}
                      className="remote-tab__qr-svg"
                      viewBox={`-4 -4 ${qrRenderState.qr.size + 8} ${qrRenderState.qr.size + 8}`}
                      shapeRendering="crispEdges"
                    >
                      <path d={qrRenderState.qr.svgPath} fill="currentColor" />
                    </svg>
                  </div>
                  <div className="remote-tab__uri-actions">
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(pairing.uri)}
                    >
                      {copiedTarget === pairing.uri ? t('remoteLinkCopied') : t('remoteCopyLink')}
                    </button>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      disabled={pairingLoading || loading}
                      onClick={() => void handleGeneratePairing()}
                    >
                      {t('remoteNewCode')}
                    </button>
                  </div>
                </div>
              ) : (
                qrRenderState.qrError && (
                  <p className="settings-note" data-tone="failed">{qrRenderState.qrError}</p>
                )
              )}

              <div className="remote-tab__pairing-meta">
                <div className="remote-tab__code-box">
                  <div>
                    <div className="remote-tab__code-label">{t('remoteSixDigitCode')}</div>
                    <code className="remote-tab__code">{pairing.code}</code>
                  </div>
                  <span className="remote-tab__ttl" data-expired={remainingSeconds <= 0 ? 'true' : 'false'}>
                    {remainingSeconds > 0
                      ? t('remoteExpiresIn', { time: formatCountdown(remainingSeconds) })
                      : t('remoteCodeExpired')}
                  </span>
                </div>

                {candidateUrls.length > 0 && (
                  <div className="remote-tab__urls">
                    <h4 className="remote-tab__urls-title">{t('remoteCandidateUrlsTitle')}</h4>
                    {candidateUrls.map((url) => (
                      <div key={url} className="remote-tab__url-row">
                        <code className="remote-tab__url">{url}</code>
                        <button
                          type="button"
                          className="secondary-button remote-tab__copy-btn"
                          onClick={() => void handleCopyValue(url)}
                        >
                          {copiedTarget === url ? t('commonCopied') : t('commonCopy')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {pairing.secret && (
                  <div className="remote-tab__urls">
                    <h4 className="remote-tab__urls-title">{t('remoteSecretTitle')}</h4>
                    <div className="remote-tab__url-row">
                      <code className="remote-tab__url">{pairing.secret}</code>
                      <button
                        type="button"
                        className="secondary-button remote-tab__copy-btn"
                        onClick={() => void handleCopyValue(pairing.secret)}
                      >
                        {copiedTarget === pairing.secret ? t('commonCopied') : t('commonCopy')}
                      </button>
                    </div>
                  </div>
                )}

                <div className="remote-tab__urls">
                  <h4 className="remote-tab__urls-title">{t('remoteEmulatorTitle')}</h4>
                  <div className="remote-tab__url-row">
                    <code className="remote-tab__url">{emuPairCommand}</code>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(emuPairCommand)}
                    >
                      {copiedTarget === emuPairCommand ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-devices-heading">
        <div className="remote-tab__group-head">
          <h2 id="remote-devices-heading" className="settings-group__title">
            {t('remoteDevicesTitle', { count: devices.length })}
          </h2>
          <button
            type="button"
            className="secondary-button remote-tab__copy-btn"
            disabled={loading}
            onClick={() => void loadSnapshot()}
          >
            {t('commonRefresh')}
          </button>
        </div>
        <div className="ui-card">
          {devices.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('remoteDevicesEmptyTitle')}</h3>
                <p>{t('remoteDevicesEmptyDesc')}</p>
              </div>
            </div>
          ) : (
            devices.map((device) => (
              <div key={device.id} className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title remote-tab__device-title">
                    <span>{device.name}</span>
                    <span className="settings-badge" data-tone="accent">
                      {formatPlatformLabel(device.platform, locale)}
                    </span>
                    {device.connected && (
                      <span className="settings-badge" data-tone="running">{t('remoteConnectedBadge')}</span>
                    )}
                  </h3>
                  <p>{t('remoteLastActivity', { time: formatLastSeen(device.lastSeenUnixMs, locale) })}</p>
                </div>
                <div className="settings-row__control">
                  <button
                    type="button"
                    className="danger-button remote-tab__btn"
                    disabled={revokingId === device.id}
                    aria-label={t('remoteRevokeAria', { name: device.name })}
                    onClick={() => void handleRevokeDevice(device.id)}
                  >
                    {revokingId === device.id ? t('remoteRevoking') : t('remoteRevoke')}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-mobile-update-heading">
        <div className="remote-tab__group-head">
          <h2 id="remote-mobile-update-heading" className="settings-group__title">
            {t('remoteMobileUpdatesTitle')}
          </h2>
          <button
            type="button"
            className="secondary-button remote-tab__copy-btn"
            disabled={loading}
            onClick={() => void loadSnapshot()}
          >
            {t('commonRefresh')}
          </button>
        </div>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <span>{t('remotePublishedApkTitle')}</span>
                <span
                  className="settings-badge"
                  data-tone={mobileUpdateAvailable ? 'running' : 'neutral'}
                >
                  {mobileUpdateAvailable ? t('remotePublishedBadge') : t('remoteNoApkBadge')}
                </span>
              </h3>
              {mobileUpdateAvailable && mobileUpdate ? (
                <>
                  {mobileMetaParts.length > 0 && <p>{mobileMetaParts.join(' · ')}</p>}
                  {mobileShaPreview && (
                    <p>
                      SHA-256:{' '}
                      <code title={mobileUpdate.sha256 ?? undefined}>{mobileShaPreview}</code>
                    </p>
                  )}
                  {mobileReleaseNotes && <p>{mobileReleaseNotes}</p>}
                </>
              ) : (
                <p>
                  {t('remoteNoApkBefore')}
                  <code>npm run release:local</code> {t('remoteNoApkAfter')}
                </p>
              )}
            </div>
          </div>

          {((mobileUpdateAvailable && mobileDownloadPath) || mobileFeedDir) && (
            <div className="remote-tab__status-urls">
              {mobileUpdateAvailable && mobileDownloadPath && (
                <div className="remote-tab__urls">
                  <h4 className="remote-tab__urls-title">{t('remoteDownloadEndpointTitle')}</h4>
                  <div className="remote-tab__url-row">
                    <code className="remote-tab__url">{mobileDownloadPath}</code>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(mobileDownloadPath)}
                    >
                      {copiedTarget === mobileDownloadPath ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </div>
                </div>
              )}

              {mobileFeedDir && (
                <div className="remote-tab__urls">
                  <h4 className="remote-tab__urls-title">{t('remoteFeedDirTitle')}</h4>
                  <div className="remote-tab__url-row">
                    <code className="remote-tab__url" title={mobileFeedDir}>
                      {mobileFeedDir}
                    </code>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(mobileFeedDir)}
                    >
                      {copiedTarget === mobileFeedDir ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-nodes-heading">
        <div className="remote-tab__group-head">
          <h2 id="remote-nodes-heading" className="settings-group__title">
            {t('remoteNodesTitle')}
          </h2>
          <div className="remote-tab__nodes-head-actions">
            <button
              type="button"
              className="secondary-button remote-tab__copy-btn"
              disabled={remoteNodesLoading}
              onClick={() => void loadRemoteNodes()}
            >
              {t('commonRefresh')}
            </button>
            <button
              type="button"
              className="primary-button remote-tab__copy-btn"
              onClick={() => {
                setRemoteNodesError(null);
                setNodeFormOpen((prev) => !prev);
              }}
            >
              {nodeFormOpen ? t('remoteNodesHideFormBtn') : t('remoteNodesAddBtn')}
            </button>
          </div>
        </div>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <p>{t('remoteNodesDesc')}</p>
            </div>
          </div>

          {remoteNodesError && (
            <div className="remote-tab__status-urls">
              <div className="remote-tab__alert" role="alert">
                <span>{remoteNodesError}</span>
                <button
                  type="button"
                  className="ghost-button remote-tab__alert-dismiss"
                  onClick={() => setRemoteNodesError(null)}
                >
                  {t('commonDismiss')}
                </button>
              </div>
            </div>
          )}

          {nodeFormOpen && (
            <form
              className="remote-tab__tailscale-details"
              onSubmit={(e) => void handleSubmitRemoteNode(e)}
            >
              <div className="remote-tab__nodes-mode-row">
                <fieldset aria-label={t('remoteNodesModeAria')} className="ui-segmented">
                  <button
                    type="button"
                    aria-pressed={nodeAuthMode === 'pair'}
                    className="ui-segmented__item"
                    disabled={nodeFormSubmitting}
                    onClick={() => setNodeAuthMode('pair')}
                  >
                    {nodeAuthMode === 'pair' && (
                      <SegmentedIndicator group="settings-remote-node-auth-mode" />
                    )}
                    <span>{t('remoteNodesModePair')}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={nodeAuthMode === 'token'}
                    className="ui-segmented__item"
                    disabled={nodeFormSubmitting}
                    onClick={() => setNodeAuthMode('token')}
                  >
                    {nodeAuthMode === 'token' && (
                      <SegmentedIndicator group="settings-remote-node-auth-mode" />
                    )}
                    <span>{t('remoteNodesModeToken')}</span>
                  </button>
                </fieldset>
              </div>

              <div className="remote-tab__nodes-form-fields">
                <div className="remote-tab__nodes-field">
                  <label htmlFor="remote-node-name" className="remote-tab__urls-title">
                    {t('remoteNodesNameLabel')}
                  </label>
                  <input
                    id="remote-node-name"
                    type="text"
                    className="ui-field remote-tab__nodes-input"
                    placeholder={t('remoteNodesNamePlaceholder')}
                    value={nodeNameInput}
                    disabled={nodeFormSubmitting}
                    onChange={(e) => setNodeNameInput(e.target.value)}
                  />
                </div>

                {nodeAuthMode === 'pair' ? (
                  <>
                    <div className="remote-tab__nodes-field">
                      <label htmlFor="remote-node-pairing-uri" className="remote-tab__urls-title">
                        {t('remoteNodesPairingUriLabel')}
                      </label>
                      <input
                        id="remote-node-pairing-uri"
                        type="text"
                        className="ui-field remote-tab__nodes-input"
                        placeholder={t('remoteNodesPairingUriPlaceholder')}
                        value={nodePairingUriInput}
                        disabled={nodeFormSubmitting}
                        onChange={(e) => setNodePairingUriInput(e.target.value)}
                      />
                    </div>
                    <div className="remote-tab__nodes-divider" role="separator">
                      <span>{t('remoteNodesManualDivider')}</span>
                    </div>
                    <div className="remote-tab__nodes-field">
                      <label htmlFor="remote-node-base-url" className="remote-tab__urls-title">
                        {t('remoteNodesBaseUrlLabel')}
                      </label>
                      <input
                        id="remote-node-base-url"
                        type="url"
                        className="ui-field remote-tab__nodes-input"
                        placeholder={t('remoteNodesBaseUrlPlaceholder')}
                        value={nodeBaseUrlInput}
                        disabled={nodeFormSubmitting}
                        onChange={(e) => setNodeBaseUrlInput(e.target.value)}
                      />
                    </div>
                    <div className="remote-tab__nodes-field-pair">
                      <div className="remote-tab__nodes-field">
                        <label htmlFor="remote-node-code" className="remote-tab__urls-title">
                          {t('remoteNodesCodeLabel')}
                        </label>
                        <input
                          id="remote-node-code"
                          type="text"
                          className="ui-field remote-tab__nodes-input"
                          placeholder={t('remoteNodesCodePlaceholder')}
                          value={nodeCodeInput}
                          disabled={nodeFormSubmitting}
                          onChange={(e) => setNodeCodeInput(e.target.value)}
                        />
                      </div>
                      <div className="remote-tab__nodes-field">
                        <label htmlFor="remote-node-secret" className="remote-tab__urls-title">
                          {t('remoteNodesSecretLabel')}
                        </label>
                        <input
                          id="remote-node-secret"
                          type="password"
                          className="ui-field remote-tab__nodes-input"
                          placeholder={t('remoteNodesSecretPlaceholder')}
                          value={nodeSecretInput}
                          disabled={nodeFormSubmitting}
                          onChange={(e) => setNodeSecretInput(e.target.value)}
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="remote-tab__nodes-field">
                      <label htmlFor="remote-node-base-url" className="remote-tab__urls-title">
                        {t('remoteNodesBaseUrlLabel')}
                      </label>
                      <input
                        id="remote-node-base-url"
                        type="url"
                        className="ui-field remote-tab__nodes-input"
                        placeholder={t('remoteNodesBaseUrlPlaceholder')}
                        value={nodeBaseUrlInput}
                        disabled={nodeFormSubmitting}
                        onChange={(e) => setNodeBaseUrlInput(e.target.value)}
                      />
                    </div>
                    <div className="remote-tab__nodes-field">
                      <label htmlFor="remote-node-token" className="remote-tab__urls-title">
                        {t('remoteNodesTokenLabel')}
                      </label>
                      <input
                        id="remote-node-token"
                        type="password"
                        className="ui-field remote-tab__nodes-input"
                        placeholder={t('remoteNodesTokenPlaceholder')}
                        value={nodeTokenInput}
                        disabled={nodeFormSubmitting}
                        onChange={(e) => setNodeTokenInput(e.target.value)}
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="remote-tab__nodes-form-actions">
                <button
                  type="button"
                  className="secondary-button remote-tab__btn"
                  disabled={nodeFormSubmitting}
                  onClick={resetRemoteNodeForm}
                >
                  {t('commonCancel')}
                </button>
                <button
                  type="submit"
                  className="primary-button remote-tab__btn"
                  disabled={nodeFormSubmitting}
                >
                  {nodeFormSubmitting
                    ? t('remoteNodesSubmitting')
                    : nodeAuthMode === 'pair'
                      ? t('remoteNodesPairSubmit')
                      : t('remoteNodesTokenSubmit')}
                </button>
              </div>
            </form>
          )}

          {remoteNodes.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('remoteNodesEmptyTitle')}</h3>
                <p>{t('remoteNodesEmptyDesc')}</p>
              </div>
            </div>
          ) : (
            remoteNodes.map((node) => {
              const badge = formatRemoteNodeBadge(node.status, locale);
              const isNodeConnected = node.status === 'connected';
              const canDisconnectNode =
                node.status === 'connected' ||
                node.status === 'reconnecting' ||
                node.status === 'connecting';
              const isBusy = nodeBusyId === node.id;
              const bootstrap = nodeBootstrapById[node.id];
              const latencyMs = bootstrap?.latencyMs ?? node.latencyMs;
              const hostLabel = bootstrap?.hostName ?? node.hostName;
              const subtitle = hostLabel ? `${hostLabel} · ${node.baseUrl}` : node.baseUrl;
              const workspaceCount = node.workspaceCount ?? bootstrap?.workspaceCount ?? null;
              const agentCount = node.agentCount ?? bootstrap?.agentCount ?? null;
              const liveRunCount = node.liveRunCount ?? bootstrap?.liveRunCount ?? null;
              const pendingApprovalCount =
                node.pendingApprovalCount ?? bootstrap?.pendingApprovalCount ?? null;
              const hasLiveMetrics =
                isNodeConnected &&
                (workspaceCount != null ||
                  agentCount != null ||
                  liveRunCount != null ||
                  pendingApprovalCount != null);
              const lastSync = lastSyncByNodeId[node.id];
              const syncSummary = lastSync ? summarizeConfigSyncResult(lastSync) : null;
              const policyNode = node as RemoteNodeWithPolicy;
              const serverAutomationsDisabled = policyNode.hostProfile?.automationsEnabled === false;
              const allowAutomations =
                policyNode.allowAutomations === true && !serverAutomationsDisabled;
              const isOnDemandOnly = !allowAutomations;

              return (
                <div
                  key={node.id}
                  className="ui-card__row settings-row settings-row--stacked"
                >
                  <div className="remote-tab__nodes-card-top">
                    <div className="settings-row__copy">
                      <h3 className="settings-row__title remote-tab__device-title">
                        <span
                          aria-hidden="true"
                          data-status={node.status}
                          className="remote-tab__node-dot"
                        />
                        <span>{node.name}</span>
                        <span className="settings-badge" data-tone={badge.tone}>
                          {badge.label}
                        </span>
                        {isOnDemandOnly && (
                          <span
                            className="settings-badge"
                            data-tone="neutral"
                            data-testid={`remote-node-ondemand-badge-${node.id}`}
                          >
                            {t('remoteNodesOnDemandOnlyBadge')}
                          </span>
                        )}
                        {isNodeConnected && latencyMs != null && (
                          <span className="remote-tab__latency-mono">
                            {t('remoteNodesLatencyBadge', { ms: latencyMs })}
                          </span>
                        )}
                      </h3>
                      <p className="remote-tab__node-subtitle">{subtitle}</p>
                      {node.lastSyncedAtUnixMs != null && (
                        <p className="remote-tab__hint">
                          {t('remoteNodesLastSynced', {
                            time: formatLocaleDateTime(node.lastSyncedAtUnixMs, locale),
                          })}
                        </p>
                      )}
                      {node.lastError && <p data-tone="failed">{node.lastError}</p>}
                    </div>
                    <div className="remote-tab__nodes-card-actions">
                      <button
                        type="button"
                        className="primary-button remote-tab__btn"
                        aria-label={t('remoteNodesOpenWorkspaceAria', { name: node.name })}
                        onClick={() => openRemoteWorkspace({ nodeId: node.id })}
                      >
                        {t('remoteNodesOpenWorkspaceBtn')}
                      </button>
                      <button
                        type="button"
                        className="secondary-button remote-tab__btn"
                        disabled={Boolean(nodeBusyId)}
                        aria-label={
                          isNodeConnected
                            ? t('remoteNodesRefreshAria', { name: node.name })
                            : t('remoteNodesConnectAria', { name: node.name })
                        }
                        onClick={() => void handleConnectRemoteNode(node.id)}
                      >
                        {isBusy && nodeBusyAction === 'connect'
                          ? t('remoteNodesConnectingBtn')
                          : isNodeConnected
                            ? t('remoteNodesRefreshBtn')
                            : t('remoteNodesConnectBtn')}
                      </button>
                      {canDisconnectNode && (
                        <button
                          type="button"
                          className="secondary-button remote-tab__btn"
                          disabled={Boolean(nodeBusyId)}
                          aria-label={t('remoteNodesDisconnectAria', { name: node.name })}
                          onClick={() => void handleDisconnectRemoteNode(node.id)}
                        >
                          {isBusy && nodeBusyAction === 'disconnect'
                            ? t('remoteNodesDisconnectingBtn')
                            : t('remoteNodesDisconnectBtn')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="danger-button remote-tab__btn"
                        disabled={Boolean(nodeBusyId)}
                        aria-label={t('remoteNodesRemoveAria', { name: node.name })}
                        onClick={() => void handleRemoveRemoteNode(node.id)}
                      >
                        {isBusy && nodeBusyAction === 'remove'
                          ? t('remoteNodesRemovingBtn')
                          : t('remoteNodesRemoveBtn')}
                      </button>
                    </div>
                  </div>

                  <div className="remote-tab__nodes-card-toolbar">
                    <div className="remote-tab__nodes-autoconnect">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(node.autoConnect)}
                        aria-label={t('remoteNodesAutoConnectAria', { name: node.name })}
                        className="ui-switch"
                        disabled={Boolean(nodeBusyId)}
                        onClick={() =>
                          void handleToggleAutoConnectRemoteNode(node.id, !node.autoConnect)
                        }
                      >
                        <span aria-hidden="true" className="ui-switch__knob" />
                      </button>
                      <div className="remote-tab__nodes-autoconnect-copy">
                        <span className="remote-tab__nodes-label">
                          {t('remoteNodesAutoConnectLabel')}
                        </span>
                        <span className="remote-tab__hint">{t('remoteNodesAutoConnectDesc')}</span>
                      </div>
                    </div>

                    <div className="remote-tab__nodes-sync-bar">
                      <span className="remote-tab__urls-title">{t('remoteNodesSyncConfigTitle')}</span>
                      <div className="remote-tab__sync-group">
                        <button
                          type="button"
                          className="remote-tab__sync-btn"
                          disabled={Boolean(nodeBusyId)}
                          aria-label={t('remoteNodesSyncMergeAria', { name: node.name })}
                          onClick={() => void handleSyncRemoteNodeConfig(node.id, 'merge')}
                        >
                          {isBusy && nodeBusyAction === 'sync' && syncingDirection === 'merge'
                            ? t('remoteNodesSyncingBtn')
                            : t('remoteNodesSyncMergeBtn')}
                        </button>
                        <button
                          type="button"
                          className="remote-tab__sync-btn"
                          disabled={Boolean(nodeBusyId)}
                          aria-label={t('remoteNodesSyncPushAria', { name: node.name })}
                          onClick={() => void handleSyncRemoteNodeConfig(node.id, 'push')}
                        >
                          {isBusy && nodeBusyAction === 'sync' && syncingDirection === 'push'
                            ? t('remoteNodesSyncingBtn')
                            : t('remoteNodesSyncPushBtn')}
                        </button>
                        <button
                          type="button"
                          className="remote-tab__sync-btn"
                          disabled={Boolean(nodeBusyId)}
                          aria-label={t('remoteNodesSyncPullAria', { name: node.name })}
                          onClick={() => void handleSyncRemoteNodeConfig(node.id, 'pull')}
                        >
                          {isBusy && nodeBusyAction === 'sync' && syncingDirection === 'pull'
                            ? t('remoteNodesSyncingBtn')
                            : t('remoteNodesSyncPullBtn')}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="remote-tab__nodes-policy-row">
                    <div className="remote-tab__nodes-autoconnect">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={allowAutomations}
                        aria-label={t('remoteNodesAllowAutomationsAria', { name: node.name })}
                        className="ui-switch"
                        disabled={Boolean(nodeBusyId) || serverAutomationsDisabled}
                        onClick={() =>
                          void handleToggleAllowAutomationsRemoteNode(
                            node.id,
                            !policyNode.allowAutomations
                          )
                        }
                      >
                        <span aria-hidden="true" className="ui-switch__knob" />
                      </button>
                      <div className="remote-tab__nodes-autoconnect-copy">
                        <span className="remote-tab__nodes-label">
                          {t('remoteNodesAllowAutomationsLabel')}
                        </span>
                        <span className="remote-tab__hint">{t('remoteNodesAllowAutomationsDesc')}</span>
                        {serverAutomationsDisabled && (
                          <span
                            className="remote-tab__hint remote-tab__nodes-policy-locked"
                            data-testid={`remote-node-server-locked-${node.id}`}
                          >
                            {t('remoteNodesAllowAutomationsServerLocked')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {(() => {
                    const mirrorStatus = contextMirrorByNode?.[node.id] ?? null;
                    const isMirrorSyncing = Boolean(contextMirrorSyncingByNode?.[node.id]);
                    const mirrorError = contextMirrorErrorByNode?.[node.id] ?? null;
                    const checksumPrefix = mirrorStatus?.checksum
                      ? mirrorStatus.checksum.replace(/^sha256:/, '').slice(0, 8)
                      : null;

                    return (
                      <div
                        className="remote-tab__mirror-strip"
                        data-testid={`remote-node-mirror-${node.id}`}
                      >
                        <div className="remote-tab__mirror-copy">
                          <div className="remote-tab__mirror-head">
                            <span className="remote-tab__nodes-label">
                              {t('remoteNodesMirrorTitle')}
                            </span>
                            <span
                              className="settings-badge"
                              data-tone={mirrorStatus?.synced ? 'running' : 'neutral'}
                              data-testid={`remote-node-mirror-badge-${node.id}`}
                            >
                              {mirrorStatus?.synced
                                ? mirrorStatus.syncedAgentCount && mirrorStatus.syncedAgentCount > 0
                                  ? t('remoteNodesMirrorSyncedAgentsBadge', {
                                      count: mirrorStatus.syncedAgentCount,
                                    })
                                  : t('remoteNodesMirrorSyncedBadge')
                                : t('remoteNodesMirrorNotSyncedBadge')}
                            </span>
                            {mirrorStatus && mirrorStatus.pendingRemoteProposalsCount > 0 && (
                              <span
                                className="settings-badge"
                                data-tone="accent"
                                data-testid={`remote-node-mirror-proposals-${node.id}`}
                              >
                                {t('remoteNodesMirrorProposals', {
                                  count: mirrorStatus.pendingRemoteProposalsCount,
                                })}
                              </span>
                            )}
                          </div>
                          {mirrorStatus?.synced ? (
                            <p className="remote-tab__hint">
                              {t('remoteNodesMirrorCounts', {
                                workstreams: mirrorStatus.workstreamCount,
                                repos: mirrorStatus.repoCount,
                                memory: mirrorStatus.projectMemoryCount,
                              })}
                              {checksumPrefix ? (
                                <>
                                  {' · '}
                                  <span className="remote-tab__mirror-meta">
                                    {t('remoteNodesMirrorChecksum', { hash: checksumPrefix })}
                                  </span>
                                </>
                              ) : null}
                              {mirrorStatus.syncedAtUnixMs != null
                                ? ` · ${formatLocaleDateTime(mirrorStatus.syncedAtUnixMs, locale)}`
                                : ''}
                            </p>
                          ) : (
                            <p className="remote-tab__hint">
                              {t('remoteNodesMirrorNotSyncedHint')}
                            </p>
                          )}
                          {mirrorError && (
                            <p
                              className="remote-tab__hint"
                              data-tone="failed"
                              data-testid={`remote-node-mirror-error-${node.id}`}
                            >
                              {mirrorError}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          className="secondary-button remote-tab__btn"
                          disabled={!isNodeConnected || isMirrorSyncing || Boolean(nodeBusyId)}
                          aria-label={t('remoteNodesMirrorSyncAria', { name: node.name })}
                          data-testid={`remote-node-mirror-sync-${node.id}`}
                          onClick={() => void pushContextMirrorFromHook?.(node.id, true)}
                        >
                          {isMirrorSyncing
                            ? t('remoteNodesMirrorSyncingBtn')
                            : t('remoteNodesMirrorSyncBtn')}
                        </button>
                      </div>
                    );
                  })()}

                  {(() => {
                    const memoryStatus = memorySyncByNode?.[node.id] ?? null;
                    const isMemorySyncing = Boolean(memorySyncingByNode?.[node.id]);
                    const memoryError =
                      memorySyncErrorByNode?.[node.id] ?? memoryStatus?.lastError ?? null;
                    const supportsMemorySync =
                      memoryStatus !== null
                        ? memoryStatus.supportsMemorySync
                        : node.supportsMemorySync;
                    const isLegacyMemoryNode = supportsMemorySync === false;
                    const lastReport = memoryStatus?.lastReport ?? null;
                    const pushCursorSeq =
                      memoryStatus?.cursors?.find((c) => c.direction === 'push')?.lastSeq ?? 0;
                    const pullCursorSeq =
                      memoryStatus?.cursors?.find((c) => c.direction === 'pull')?.lastSeq ?? 0;
                    const pushedCount = lastReport
                      ? lastReport.pushedObservations +
                        lastReport.pushedUpdatedObservations +
                        lastReport.pushedRelations +
                        lastReport.pushedSessions +
                        lastReport.pushedPrompts
                      : pushCursorSeq;
                    const pulledCount = lastReport
                      ? lastReport.pulledObservations +
                        lastReport.pulledUpdatedObservations +
                        lastReport.pulledRelations +
                        lastReport.pulledSessions +
                        lastReport.pulledPrompts
                      : pullCursorSeq;
                    const pendingCount = memoryStatus?.pendingOutboundDeltas ?? 0;
                    const conflictsCount =
                      memoryStatus?.unresolvedConflicts ??
                      (lastReport
                        ? lastReport.pulledConflicts + lastReport.pushedConflicts
                        : 0);
                    const lastSyncTs =
                      memoryStatus?.lastSyncAt ?? lastReport?.syncedAtUnixSecs ?? null;
                    const hasSynced =
                      (lastSyncTs != null && lastSyncTs > 0) ||
                      memoryStatus?.lastStatus === 'ok';
                    const memoryBadge = isLegacyMemoryNode
                      ? {
                          label: t('remoteNodesMemorySyncBadgeLegacy'),
                          tone: 'neutral' as const,
                        }
                      : isMemorySyncing
                        ? {
                            label: t('remoteNodesMemorySyncBadgeSyncing'),
                            tone: 'accent' as const,
                          }
                        : memoryError
                          ? {
                              label: t('remoteNodesMemorySyncBadgeError'),
                              tone: 'failed' as const,
                            }
                          : hasSynced
                            ? {
                                label: t('remoteNodesMemorySyncBadgeSynced'),
                                tone: 'running' as const,
                              }
                            : {
                                label: t('remoteNodesMemorySyncBadgeIdle'),
                                tone: 'neutral' as const,
                              };
                    const mcpCopyKey = `memory-mcp:${node.id}`;
                    const isMcpCopied = copiedTarget === mcpCopyKey;

                    return (
                      <div
                        className="remote-tab__mirror-strip"
                        data-testid={`remote-node-memory-sync-${node.id}`}
                      >
                        <div className="remote-tab__mirror-copy">
                          <div className="remote-tab__mirror-head">
                            <span className="remote-tab__nodes-label">
                              {t('remoteNodesMemorySyncTitle')}
                            </span>
                            <span
                              className="settings-badge"
                              data-tone={memoryBadge.tone}
                              data-testid={`remote-node-memory-sync-badge-${node.id}`}
                            >
                              {memoryBadge.label}
                            </span>
                            {!isLegacyMemoryNode && conflictsCount > 0 && (
                              <span
                                className="settings-badge"
                                data-tone="warning"
                                data-testid={`remote-node-memory-sync-conflicts-${node.id}`}
                              >
                                {t('remoteNodesMemorySyncConflictsBadge', {
                                  count: conflictsCount,
                                })}
                              </span>
                            )}
                          </div>
                          {isLegacyMemoryNode ? (
                            <p className="remote-tab__hint">
                              {t('remoteNodesMemorySyncLegacyHint')}
                            </p>
                          ) : (
                            <p
                              className="remote-tab__hint"
                              data-testid={`remote-node-memory-sync-metrics-${node.id}`}
                            >
                              {t('remoteNodesMemorySyncMetrics', {
                                pushed: pushedCount,
                                pulled: pulledCount,
                                pending: pendingCount,
                                conflicts: conflictsCount,
                                lastSync: formatMemorySyncTimestamp(lastSyncTs, locale),
                              })}
                            </p>
                          )}
                          {memoryError && (
                            <p
                              className="remote-tab__hint"
                              data-tone="failed"
                              data-testid={`remote-node-memory-sync-error-${node.id}`}
                            >
                              {memoryError}
                            </p>
                          )}
                        </div>
                        <div className="remote-tab__nodes-card-actions">
                          <button
                            type="button"
                            className="secondary-button remote-tab__btn"
                            disabled={
                              !isNodeConnected ||
                              isLegacyMemoryNode ||
                              isMemorySyncing ||
                              Boolean(nodeBusyId)
                            }
                            aria-label={t('remoteNodesMemorySyncAria', { name: node.name })}
                            data-testid="remote-memory-sync-btn"
                            data-node-id={node.id}
                            onClick={() => void remoteNodeStore.syncNodeMemory(node.id)}
                          >
                            <RefreshCwIcon
                              size={12}
                              className={isMemorySyncing ? 'animate-spin' : undefined}
                            />
                            <span>
                              {isMemorySyncing
                                ? t('remoteNodesMemorySyncingBtn')
                                : t('remoteNodesMemorySyncBtn')}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="secondary-button remote-tab__btn"
                            disabled={
                              !node.baseUrl?.trim() &&
                              !memoryStatus?.remoteEndpointSnippet?.mcpConfigJson
                            }
                            aria-label={t('remoteNodesMemoryCopyMcpAria', { name: node.name })}
                            data-testid="remote-memory-copy-mcp-btn"
                            data-node-id={node.id}
                            onClick={() =>
                              void handleCopyRemoteMemoryMcpConfig(node, memoryStatus)
                            }
                          >
                            {isMcpCopied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                            <span>
                              {isMcpCopied
                                ? t('commonCopied')
                                : t('remoteNodesMemoryCopyMcpBtn')}
                            </span>
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {hasLiveMetrics && (
                    <div
                      className="remote-tab__callout"
                      data-testid={`remote-node-summary-${node.id}`}
                    >
                      <div className="remote-tab__nodes-metrics-grid">
                        <div className="remote-tab__nodes-metric">
                          <span className="remote-tab__hint">{t('remoteNodesSummaryWorkspaces')}</span>
                          <strong className="remote-tab__nodes-metric-value">
                            {workspaceCount ?? 0}
                          </strong>
                        </div>
                        <div className="remote-tab__nodes-metric">
                          <span className="remote-tab__hint">{t('remoteNodesSummaryAgents')}</span>
                          <strong className="remote-tab__nodes-metric-value">
                            {agentCount ?? 0}
                          </strong>
                        </div>
                        <div className="remote-tab__nodes-metric">
                          <span className="remote-tab__hint">{t('remoteNodesSummaryLiveRuns')}</span>
                          <strong className="remote-tab__nodes-metric-value">
                            {liveRunCount ?? 0}
                          </strong>
                        </div>
                        <div className="remote-tab__nodes-metric">
                          <span className="remote-tab__hint">{t('remoteNodesSummaryApprovals')}</span>
                          <strong
                            className={
                              (pendingApprovalCount ?? 0) > 0
                                ? 'remote-tab__nodes-metric-value remote-tab__nodes-metric-value--amber'
                                : 'remote-tab__nodes-metric-value'
                            }
                          >
                            {pendingApprovalCount ?? 0}
                          </strong>
                        </div>
                      </div>
                    </div>
                  )}

                  {lastSync && syncSummary && (
                    <div
                      className="remote-tab__callout"
                      role="status"
                      data-testid={`remote-node-sync-feedback-${node.id}`}
                    >
                      <div className="remote-tab__nodes-sync-head">
                        <span className="remote-tab__nodes-label">
                          {t('remoteNodesSyncFeedbackTitle', {
                            direction: formatSyncDirectionLabel(lastSync.direction, locale),
                            time: formatLocaleDateTime(lastSync.syncedAtUnixMs, locale),
                          })}
                        </span>
                        {lastSync.dryRun && (
                          <span className="settings-badge" data-tone="neutral">
                            {t('remoteNodesSyncDryRunBadge')}
                          </span>
                        )}
                      </div>
                      <p className="remote-tab__hint">
                        {t('remoteNodesSyncCounts', {
                          agents: syncSummary.agents,
                          playbooks: syncSummary.playbooks,
                          campaigns: syncSummary.campaigns,
                          preferences: syncSummary.preferences,
                        })}
                      </p>
                      <p className="remote-tab__hint">
                        {t('remoteNodesSyncSkippedSensitive', {
                          count: lastSync.skippedSensitiveCount,
                        })}
                      </p>
                      {lastSync.warnings.length > 0 && (
                        <p className="remote-tab__hint" data-tone="warning">
                          {lastSync.warnings.join(' · ')}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
    </>
  );
};
