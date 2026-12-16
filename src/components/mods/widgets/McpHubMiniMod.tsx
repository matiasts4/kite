import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  Plus,
  Puzzle,
  RefreshCw,
  Settings2,
  Zap,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { invokeCommand } from '../../../lib/ipc';
import {
  listInstalledPlugins,
  testPluginMcpServer,
  type PluginRecordDto,
} from '../../../lib/ipc/pluginRuntime';
import { openMarketplace } from '../../../lib/marketplaceNav';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import { publishModHostSlice } from '../../../lib/mods/modHostContext';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModMcpServerItem, ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import { AddCustomMcpModal } from '../../views/plugins/AddCustomMcpModal';
import './high-utility-mods.css';
import '../titlebar-mod-pills.css';

interface ProviderMcpServerDto {
  id?: string;
  name: string;
  provider?: string;
  providerLabel?: string;
  transport?: string;
  url?: string;
  command?: string;
  status?: string;
  enabled?: boolean;
  toolCount?: number;
  tools?: unknown[];
  pluginId?: string;
  lastError?: string | null;
  latencyMs?: number | null;
}

function isHashedSessionMcpName(raw?: string): boolean {
  return Boolean(raw && /_[0-9a-f]{8}$/i.test(raw.trim()));
}

function collapseDoubledMcpName(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.+)_\1$/i);
  return match ? match[1] : trimmed;
}

function canonicalMcpServerKey(raw?: string): string {
  if (!raw) return '';
  let normalized = raw
    .trim()
    .toLowerCase()
    .replace(/^mcp:[^:]+:/, '')
    .trim();
  const doubled = normalized.match(/^(.+)_\1$/);
  if (doubled) {
    normalized = doubled[1];
  }
  return normalized;
}

function statusPriority(status: ModMcpServerItem['status']): number {
  switch (status) {
    case 'error':
      return 3;
    case 'needs_config':
      return 2;
    case 'connected':
      return 1;
    default:
      return 0;
  }
}

function normalizeServerStatus(raw?: string): ModMcpServerItem['status'] {
  if (raw === 'connected') return 'connected';
  if (raw === 'needs_config' || raw === 'needs-config') return 'needs_config';
  if (raw === 'error' || raw === 'failed') return 'error';
  return 'configured';
}

function isDisabledServer(server: ProviderMcpServerDto): boolean {
  if (server.enabled === false) return true;
  const s = server.status?.trim().toLowerCase();
  return s === 'disabled' || s === 'inactive';
}

function normalizeTransport(server: ProviderMcpServerDto): 'http' | 'stdio' {
  const t = server.transport?.trim().toLowerCase() ?? '';
  if (t === 'http' || t === 'sse' || t.startsWith('http://') || t.startsWith('https://') || server.url) {
    return 'http';
  }
  return 'stdio';
}

interface ProviderMcpResponse {
  allServers?: ProviderMcpServerDto[];
  servers?: ProviderMcpServerDto[];
}

export async function refreshMcpHubSlice(): Promise<ModMcpServerItem[]> {
  const [providerRes, installedPlugins] = await Promise.all([
    invokeCommand<ProviderMcpResponse>('list_provider_mcp_servers', {}).catch((err) => {
      console.warn('[McpHubMiniMod] Failed to list provider MCP servers:', err);
      return { allServers: [] } as ProviderMcpResponse;
    }),
    typeof listInstalledPlugins === 'function'
      ? listInstalledPlugins().catch((err) => {
          console.warn('[McpHubMiniMod] Failed to list installed plugins:', err);
          return [] as PluginRecordDto[];
        })
      : Promise.resolve([] as PluginRecordDto[]),
  ]);

  const rawList: ProviderMcpServerDto[] = Array.isArray(providerRes?.allServers)
    ? providerRes.allServers
    : Array.isArray(providerRes?.servers)
      ? providerRes.servers
      : [];

  const pluginInfoByCanonical = new Map<string, { dirId: string; serverId: string }>();
  for (const plugin of installedPlugins) {
    if (!plugin.enabled) continue;
    for (const srv of plugin.mcpServers ?? []) {
      const info = { dirId: plugin.dirId, serverId: srv.id };
      const byName = canonicalMcpServerKey(srv.serverName);
      const byId = canonicalMcpServerKey(srv.id);
      if (byName) pluginInfoByCanonical.set(byName, info);
      if (byId) pluginInfoByCanonical.set(byId, info);
    }
  }

  const deduped = new Map<string, ModMcpServerItem>();
  for (const item of rawList) {
    if (isDisabledServer(item)) continue;
    if (isHashedSessionMcpName(item.name) || isHashedSessionMcpName(item.id)) continue;

    const canonicalKey = canonicalMcpServerKey(item.name) || canonicalMcpServerKey(item.id);
    if (!canonicalKey) continue;

    const toolCount =
      typeof item.toolCount === 'number'
        ? item.toolCount
        : Array.isArray(item.tools)
          ? item.tools.length
          : 0;
    const matchedPlugin =
      pluginInfoByCanonical.get(canonicalKey) ??
      pluginInfoByCanonical.get(canonicalMcpServerKey(item.id));
    const incomingStatus = normalizeServerStatus(item.status);
    const incomingTransport = normalizeTransport(item);
    const cleanName = collapseDoubledMcpName(item.name || item.id || canonicalKey);
    const incomingProvider = item.provider?.trim().toLowerCase() || '';
    const incomingPluginId = item.pluginId ?? matchedPlugin?.dirId ?? null;
    const incomingId = matchedPlugin?.serverId || item.id || cleanName;

    const existing = deduped.get(canonicalKey);
    if (!existing) {
      deduped.set(canonicalKey, {
        id: incomingId,
        name: cleanName,
        transport: incomingTransport,
        status: incomingStatus,
        toolCount,
        pluginId: incomingPluginId,
        providers: incomingProvider ? [incomingProvider] : [],
        lastError: item.lastError ?? null,
        latencyMs: typeof item.latencyMs === 'number' ? item.latencyMs : null,
      });
      continue;
    }

    const mergedProviders = Array.from(
      new Set([...(existing.providers ?? []), ...(incomingProvider ? [incomingProvider] : [])])
    );
    const preferIncomingStatus = statusPriority(incomingStatus) > statusPriority(existing.status);
    const gainedPluginId = !existing.pluginId && Boolean(incomingPluginId);
    const preferCleanName =
      cleanName.length < existing.name.length &&
      canonicalMcpServerKey(cleanName) === canonicalKey;

    deduped.set(canonicalKey, {
      ...existing,
      id: gainedPluginId ? incomingId : existing.id,
      name: preferCleanName ? cleanName : existing.name,
      transport: existing.transport === 'http' || incomingTransport === 'http' ? 'http' : 'stdio',
      status: preferIncomingStatus ? incomingStatus : existing.status,
      toolCount: Math.max(existing.toolCount, toolCount),
      pluginId: existing.pluginId ?? incomingPluginId,
      providers: mergedProviders,
      lastError: existing.lastError ?? item.lastError ?? null,
      latencyMs:
        existing.latencyMs ?? (typeof item.latencyMs === 'number' ? item.latencyMs : null),
    });
  }

  // Also include plugin-owned MCP servers missing required config if not already returned
  for (const plugin of installedPlugins) {
    if (!plugin.enabled) continue;
    for (const srv of plugin.mcpServers ?? []) {
      const canonicalKey = canonicalMcpServerKey(srv.serverName) || canonicalMcpServerKey(srv.id);
      if (!canonicalKey) continue;
      const existing = deduped.get(canonicalKey);
      const srvStatus: ModMcpServerItem['status'] = srv.needsConfig ? 'needs_config' : 'configured';
      if (existing) {
        deduped.set(canonicalKey, {
          ...existing,
          id: existing.pluginId ? existing.id : srv.id,
          pluginId: existing.pluginId ?? plugin.dirId,
          status:
            statusPriority(srvStatus) > statusPriority(existing.status)
              ? srvStatus
              : existing.status,
          providers: Array.from(new Set([...(existing.providers ?? []), 'kite'])),
        });
        continue;
      }
      deduped.set(canonicalKey, {
        id: srv.id,
        name: collapseDoubledMcpName(srv.serverName),
        transport: srv.transport === 'http' ? 'http' : 'stdio',
        status: srvStatus,
        toolCount: 0,
        pluginId: plugin.dirId,
        providers: ['kite'],
        lastError: null,
        latencyMs: null,
      });
    }
  }

  const servers = Array.from(deduped.values());

  let readyCount = 0;
  let needsConfigCount = 0;
  let errorCount = 0;
  for (const s of servers) {
    if (s.status === 'connected' || s.status === 'configured') readyCount += 1;
    else if (s.status === 'needs_config') needsConfigCount += 1;
    else if (s.status === 'error') errorCount += 1;
  }

  publishModHostSlice('mcp', {
    servers,
    totalCount: servers.length,
    readyCount,
    needsConfigCount,
    errorCount,
    updatedAtMs: Date.now(),
  });
  return servers;
}

export const McpHubMiniMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const { locale } = useMessages(modsSecondaryAndArgosUiMessages);
  const mcpSlice = useModHostSlice('mcp');
  const [refreshing, setRefreshing] = useState(false);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const showOnlyIssuesFirst = config?.showOnlyIssues === true;

  const loadServers = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshMcpHubSlice();
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadServers();
    if (typeof window === 'undefined') return undefined;
    const onUpdated = () => {
      void loadServers();
    };
    window.addEventListener('kite:plugins-updated', onUpdated);
    return () => window.removeEventListener('kite:plugins-updated', onUpdated);
  }, [loadServers]);

  const orderedServers = useMemo(() => {
    const copy = [...mcpSlice.servers];
    if (showOnlyIssuesFirst) {
      const rank = (s: ModMcpServerItem['status']) =>
        s === 'error' ? 0 : s === 'needs_config' ? 1 : s === 'connected' ? 2 : 3;
      copy.sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name));
    }
    return copy;
  }, [mcpSlice.servers, showOnlyIssuesFirst]);

  const aggregateTone: ModTone =
    mcpSlice.errorCount > 0
      ? 'danger'
      : mcpSlice.needsConfigCount > 0
        ? 'warn'
        : mcpSlice.readyCount > 0
          ? 'ok'
          : 'neutral';

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'mcp-hub',
    onLegacyAction: onAction,
  } as const;

  const totalToolsCount = useMemo(
    () => mcpSlice.servers.reduce((acc, s) => acc + (s.toolCount > 0 ? s.toolCount : 0), 0),
    [mcpSlice.servers]
  );

  const isEs = locale === 'es';
  const copy = {
    title: isEs ? 'Centro MCP' : 'MCP Hub',
    subtitle: isEs
      ? `${mcpSlice.readyCount}/${mcpSlice.totalCount} servidores`
      : `${mcpSlice.readyCount}/${mcpSlice.totalCount} servers`,
    summaryLine: isEs
      ? `${mcpSlice.readyCount}/${mcpSlice.totalCount} servidores listos${totalToolsCount > 0 ? ` · ${totalToolsCount} herr.` : ''}`
      : `${mcpSlice.readyCount}/${mcpSlice.totalCount} servers ready${totalToolsCount > 0 ? ` · ${totalToolsCount} tools` : ''}`,
    empty: isEs
      ? 'No hay servidores MCP activos. Agrega uno o explora el Marketplace.'
      : 'No active MCP servers yet. Add a custom MCP or browse the Marketplace.',
    test: isEs ? 'Probar' : 'Test',
    configure: isEs ? 'Configurar' : 'Configure',
    addMcp: isEs ? 'Agregar MCP' : 'Add MCP',
    marketplace: isEs ? 'Marketplace' : 'Marketplace',
    connected: isEs ? 'Conectado' : 'Connected',
    configured: isEs ? 'Listo' : 'Ready',
    needsConfig: isEs ? 'Falta config.' : 'Needs config',
    error: isEs ? 'Error' : 'Error',
    toolsLabel: (n: number) => (isEs ? `${n} herr.` : `${n} tools`),
    hostsLabel: (n: number) => (isEs ? `${n} hosts` : `${n} hosts`),
    refreshAria: isEs ? 'Actualizar servidores MCP' : 'Refresh MCP servers',
  };

  const handleTestServer = async (srv: ModMcpServerItem) => {
    if (!srv.pluginId || testingKey) return;
    const key = srv.id;
    setTestingKey(key);
    setTestNotice(null);
    try {
      const res = await testPluginMcpServer(srv.id);
      const count = res.toolCount ?? res.toolNames?.length ?? 0;
      if (res.ok) {
        setTestNotice(
          isEs
            ? `${srv.name}: OK (${count} herramientas, ${res.latencyMs}ms)`
            : `${srv.name}: OK (${count} tools, ${res.latencyMs}ms)`
        );
      } else {
        setTestNotice(`${srv.name}: ${res.error || copy.error}`);
      }
      await refreshMcpHubSlice();
    } catch (err) {
      setTestNotice(`${srv.name}: ${err instanceof Error ? err.message : copy.error}`);
    } finally {
      setTestingKey(null);
    }
  };

  const handleOpenPluginsSettings = () => {
    dispatchModIntent({ type: 'settings.open', tab: 'plugins' }, intentOpts);
  };

  const handleOpenMarketplace = () => {
    openMarketplace({ pillar: 'plugins', subTab: 'gallery' });
  };

  const handleCustomMcpInstalled = async () => {
    await refreshMcpHubSlice();
  };

  if (region === 'status-bar' && slot !== 'titlebar.pill') {
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${aggregateTone}`}
        data-testid="mcp-hub-statusbar"
        onClick={() =>
          onOpenInDock
            ? onOpenInDock()
            : dispatchModIntent({ type: 'mod.openDock', modId: 'mcp-hub' }, intentOpts)
        }
        title={`${copy.title} · ${copy.subtitle}`}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          MCP {mcpSlice.readyCount}/{mcpSlice.totalCount}
        </span>
      </button>
    );
  }

  const content = (
    <div className="minimod-stack" data-testid="mcp-hub-content">
      {orderedServers.length > 0 && (
        <div className="minimod-summary-bar" data-testid="mcp-hub-summary">
          <span>{copy.summaryLine}</span>
        </div>
      )}

      {testNotice && (
        <div className="hum-badge hum-tone--accent" data-testid="mcp-hub-test-notice" role="status">
          <CheckCircle2 size={11} aria-hidden="true" />
          <span>{testNotice}</span>
        </div>
      )}

      {orderedServers.length === 0 ? (
        <div className="minimod-empty" data-testid="mcp-hub-empty">
          {copy.empty}
        </div>
      ) : (
        <ul className="minimod-server-list" data-testid="mcp-hub-server-list">
          {orderedServers.map((srv) => {
            const tone: ModTone =
              srv.status === 'error'
                ? 'danger'
                : srv.status === 'needs_config'
                  ? 'warn'
                  : srv.status === 'connected'
                    ? 'ok'
                    : 'accent';
            const statusText =
              srv.status === 'connected'
                ? copy.connected
                : srv.status === 'needs_config'
                  ? copy.needsConfig
                  : srv.status === 'error'
                    ? copy.error
                    : copy.configured;
            const isTesting = testingKey === srv.id;

            return (
              <li
                key={srv.id}
                className="minimod-server-row"
                data-testid={`mcp-hub-server-${srv.name}`}
              >
                <div className="minimod-server-row__main">
                  <div className="minimod-server-row__top">
                    <span className={`hum-dot hum-tone--${tone}`} aria-hidden="true" />
                    <span className="minimod-server-row__name">{srv.name}</span>
                    <span className="hum-badge hum-tone--neutral">
                      {srv.transport.toUpperCase()}
                    </span>
                    {srv.providers && srv.providers.length > 1 && (
                      <span
                        className="hum-badge hum-tone--neutral"
                        title={srv.providers.join(', ')}
                      >
                        {copy.hostsLabel(srv.providers.length)}
                      </span>
                    )}
                  </div>
                  <span className="minimod-server-row__meta">
                    {statusText}
                    {srv.toolCount > 0 ? ` · ${copy.toolsLabel(srv.toolCount)}` : ''}
                    {srv.latencyMs != null ? ` · ${srv.latencyMs}ms` : ''}
                  </span>
                  {srv.lastError && (
                    <span className="minimod-server-row__error" title={srv.lastError}>
                      {srv.lastError}
                    </span>
                  )}
                </div>

                <div className="minimod-server-row__actions">
                  {srv.status === 'needs_config' ? (
                    <button
                      type="button"
                      className="minimod-action-btn"
                      onClick={handleOpenPluginsSettings}
                    >
                      <Settings2 size={11} aria-hidden="true" />
                      <span>{copy.configure}</span>
                    </button>
                  ) : srv.pluginId ? (
                    <button
                      type="button"
                      className="minimod-action-btn"
                      data-testid={`mcp-hub-test-${srv.name}`}
                      disabled={isTesting}
                      onClick={() => void handleTestServer(srv)}
                    >
                      {isTesting ? (
                        <Loader2 size={11} className="tp-spin" aria-hidden="true" />
                      ) : (
                        <Zap size={11} aria-hidden="true" />
                      )}
                      <span>{copy.test}</span>
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="minimod-footer">
        <button
          type="button"
          className="minimod-action-btn minimod-action-btn--primary"
          data-testid="mcp-hub-add-btn"
          onClick={() => setCustomModalOpen(true)}
        >
          <Plus size={12} aria-hidden="true" />
          <span>{copy.addMcp}</span>
        </button>

        <div style={{ display: 'inline-flex', gap: '4px' }}>
          <button
            type="button"
            className="minimod-action-btn"
            aria-label={copy.refreshAria}
            disabled={refreshing}
            onClick={() => void loadServers()}
          >
            <RefreshCw size={11} className={refreshing ? 'tp-spin' : undefined} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="minimod-action-btn"
            data-testid="mcp-hub-marketplace-btn"
            onClick={handleOpenMarketplace}
          >
            <ExternalLink size={11} aria-hidden="true" />
            <span>{copy.marketplace}</span>
          </button>
        </div>
      </div>

      {customModalOpen && (
        <AddCustomMcpModal
          open={customModalOpen}
          onClose={() => setCustomModalOpen(false)}
          onInstalled={handleCustomMcpInstalled}
        />
      )}
    </div>
  );

  if (slot === 'titlebar.pill') {
    return content;
  }

  return (
    <PanelShell surface="nested" padded className="hum-panel" data-testid="mcp-hub-dock">
      <PanelHeader
        compact
        icon={<Puzzle size={14} aria-hidden="true" />}
        title={copy.title}
        subtitle={copy.subtitle}
      />
      <div className="hum-body">{content}</div>
    </PanelShell>
  );
};

export default McpHubMiniMod;
