import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Settings2,
  X,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { invokeCommand } from '../../../lib/ipc';
import {
  installCustomMcpServer,
  listInstalledPlugins,
  testPluginMcpServer,
  type CustomMcpInstallSpec,
  type PluginRecordDto,
} from '../../../lib/ipc/pluginRuntime';
import { openMarketplace } from '../../../lib/marketplaceNav';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import { publishModHostSlice } from '../../../lib/mods/modHostContext';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModMcpServerItem, ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelShell } from '../../ui/PanelPrimitives';
import { AddCustomMcpModal, parseShellArgs } from '../../views/plugins/AddCustomMcpModal';
import './mcp-hub-mod.css';

type McpHubFilter = 'all' | 'ready' | 'issues';
type QuickTransport = 'stdio' | 'http';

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

interface ProviderMcpResponse {
  allServers?: ProviderMcpServerDto[];
  servers?: ProviderMcpServerDto[];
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
  const normalized = raw.trim().toLowerCase().replace(/^mcp:[^:]+:/, '').trim();
  const doubled = normalized.match(/^(.+)_\1$/);
  return doubled ? doubled[1] : normalized;
}

function statusPriority(status: ModMcpServerItem['status']): number {
  if (status === 'error') return 3;
  if (status === 'needs_config') return 2;
  if (status === 'connected') return 1;
  return 0;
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
  return t === 'http' || t === 'sse' || t.startsWith('http://') || t.startsWith('https://') || server.url
    ? 'http'
    : 'stdio';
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

    const preferIncomingStatus = statusPriority(incomingStatus) > statusPriority(existing.status);
    const gainedPluginId = !existing.pluginId && Boolean(incomingPluginId);
    const preferCleanName =
      cleanName.length < existing.name.length && canonicalMcpServerKey(cleanName) === canonicalKey;

    deduped.set(canonicalKey, {
      ...existing,
      id: gainedPluginId ? incomingId : existing.id,
      name: preferCleanName ? cleanName : existing.name,
      transport: existing.transport === 'http' || incomingTransport === 'http' ? 'http' : 'stdio',
      status: preferIncomingStatus ? incomingStatus : existing.status,
      toolCount: Math.max(existing.toolCount, toolCount),
      pluginId: existing.pluginId ?? incomingPluginId,
      providers: Array.from(new Set([...(existing.providers ?? []), ...(incomingProvider ? [incomingProvider] : [])])),
      lastError: existing.lastError ?? item.lastError ?? null,
      latencyMs: existing.latencyMs ?? (typeof item.latencyMs === 'number' ? item.latencyMs : null),
    });
  }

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
          status: statusPriority(srvStatus) > statusPriority(existing.status) ? srvStatus : existing.status,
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
  const [testNotice, setTestNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [filter, setFilter] = useState<McpHubFilter>('all');

  const [addOpen, setAddOpen] = useState(false);
  const [addTransport, setAddTransport] = useState<QuickTransport>('stdio');
  const [addName, setAddName] = useState('');
  const [addCommand, setAddCommand] = useState('npx');
  const [addArgs, setAddArgs] = useState('');
  const [addUrl, setAddUrl] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [customModalOpen, setCustomModalOpen] = useState(false);

  const showOnlyIssuesFirst = config?.showOnlyIssues === true;
  const isPopover = slot === 'titlebar.pill';
  const isEs = locale === 'es';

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
    const onUpdated = () => void loadServers();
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

  const filteredServers = useMemo(() => {
    if (filter === 'ready') {
      return orderedServers.filter((s) => s.status === 'connected' || s.status === 'configured');
    }
    if (filter === 'issues') {
      return orderedServers.filter((s) => s.status === 'needs_config' || s.status === 'error');
    }
    return orderedServers;
  }, [orderedServers, filter]);

  const totalToolsCount = useMemo(
    () => mcpSlice.servers.reduce((acc, s) => acc + (s.toolCount > 0 ? s.toolCount : 0), 0),
    [mcpSlice.servers],
  );

  const issuesCount = mcpSlice.needsConfigCount + mcpSlice.errorCount;
  const aggregateTone: ModTone =
    mcpSlice.errorCount > 0 ? 'danger' : mcpSlice.needsConfigCount > 0 ? 'warn' : mcpSlice.readyCount > 0 ? 'ok' : 'neutral';
  const issuesTone: ModTone = mcpSlice.errorCount > 0 ? 'danger' : mcpSlice.needsConfigCount > 0 ? 'warn' : 'neutral';
  const intentOpts = { explicitUserGesture: true, sourceModId: 'mcp-hub', onLegacyAction: onAction } as const;

  const copy = {
    title: isEs ? 'Centro MCP' : 'MCP Hub',
    subtitle: isEs ? `${mcpSlice.readyCount}/${mcpSlice.totalCount} servidores` : `${mcpSlice.readyCount}/${mcpSlice.totalCount} servers`,
    summaryLine: isEs
      ? `${mcpSlice.readyCount}/${mcpSlice.totalCount} servidores listos${totalToolsCount > 0 ? ` · ${totalToolsCount} herr.` : ''}`
      : `${mcpSlice.readyCount}/${mcpSlice.totalCount} servers ready${totalToolsCount > 0 ? ` · ${totalToolsCount} tools` : ''}`,
    empty: isEs
      ? 'No hay servidores MCP activos. Agrega uno o explora el Marketplace.'
      : 'No active MCP servers yet. Add a custom MCP or browse the Marketplace.',
    emptyReady: isEs ? 'No hay servidores listos todavía.' : 'No ready servers yet.',
    emptyIssues: isEs ? 'Sin incidencias detectadas.' : 'No issues detected.',
    showAll: isEs ? 'Mostrar todos' : 'Show all',
    filterAll: isEs ? 'Todos' : 'All',
    filterReady: isEs ? 'Listos' : 'Ready',
    filterIssues: isEs ? 'Incidencias' : 'Issues',
    test: isEs ? 'Probar' : 'Test',
    configure: isEs ? 'Configurar' : 'Configure',
    add: isEs ? 'Agregar' : 'Add',
    addServerTitle: isEs ? 'Agregar servidor MCP' : 'Add MCP server',
    addServerSubmit: isEs ? 'Agregar servidor' : 'Add server',
    adding: isEs ? 'Agregando...' : 'Adding...',
    cancel: isEs ? 'Cancelar' : 'Cancel',
    advancedJson: isEs ? 'Avanzado / JSON' : 'Advanced / JSON',
    nameLabel: isEs ? 'Nombre' : 'Name',
    commandLabel: isEs ? 'Comando' : 'Command',
    argsLabel: isEs ? 'Argumentos' : 'Args',
    urlLabel: isEs ? 'URL del servidor' : 'Server URL',
    nameRequired: isEs ? 'Ingresa un nombre de servidor.' : 'Enter a server name.',
    commandRequired: isEs ? 'Ingresa un comando.' : 'Enter a command.',
    urlRequired: isEs ? 'Ingresa una URL http(s) válida.' : 'Enter a valid http(s) URL.',
    marketplace: 'Marketplace',
    openPlugins: isEs ? 'Abrir plugins' : 'Open plugins',
    needsConfig: isEs ? 'Falta config' : 'Needs config',
    error: 'Error',
    toolsLabel: (n: number) => (isEs ? `${n} herr.` : `${n} tools`),
    refreshAria: isEs ? 'Actualizar servidores MCP' : 'Refresh MCP servers',
    dismissAria: isEs ? 'Cerrar aviso' : 'Dismiss notice',
    closeAddAria: isEs ? 'Cerrar formulario' : 'Close add server form',
  };

  const resetQuickForm = () => {
    setAddTransport('stdio');
    setAddName('');
    setAddCommand('npx');
    setAddArgs('');
    setAddUrl('');
    setAddError(null);
  };

  const closeQuickForm = () => {
    if (addSubmitting) return;
    setAddOpen(false);
    resetQuickForm();
  };

  const handleToggleAdd = () => {
    if (addOpen) {
      closeQuickForm();
      return;
    }
    setCustomModalOpen(false);
    setAddError(null);
    setAddOpen(true);
  };

  const handleQuickSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (addSubmitting) return;
    setAddError(null);

    const trimmedName = addName.trim();
    if (!trimmedName) {
      setAddError(copy.nameRequired);
      return;
    }

    let spec: CustomMcpInstallSpec;
    if (addTransport === 'http') {
      const trimmedUrl = addUrl.trim();
      if (!/^https?:\/\/\S+/i.test(trimmedUrl)) {
        setAddError(copy.urlRequired);
        return;
      }
      spec = { name: trimmedName, displayName: trimmedName, transport: 'http', url: trimmedUrl };
    } else {
      const trimmedCommand = addCommand.trim();
      if (!trimmedCommand) {
        setAddError(copy.commandRequired);
        return;
      }
      spec = {
        name: trimmedName,
        displayName: trimmedName,
        transport: 'stdio',
        command: trimmedCommand,
        args: parseShellArgs(addArgs),
      };
    }

    setAddSubmitting(true);
    try {
      await installCustomMcpServer(spec);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kite:plugins-updated'));
      }
      await refreshMcpHubSlice();
      setTestNotice({ text: isEs ? `${trimmedName}: agregado` : `${trimmedName}: added`, ok: true });
      setAddOpen(false);
      resetQuickForm();
    } catch (err) {
      console.warn('[McpHubMiniMod] Failed to add custom MCP server:', err);
      setAddError((err instanceof Error ? err.message : String(err)) || copy.error);
    } finally {
      setAddSubmitting(false);
    }
  };

  const handleTestServer = async (srv: ModMcpServerItem) => {
    if (!srv.pluginId || testingKey) return;
    setTestingKey(srv.id);
    setTestNotice(null);
    try {
      const res = await testPluginMcpServer(srv.id);
      const count = res.toolCount ?? res.toolNames?.length ?? 0;
      setTestNotice(
        res.ok
          ? {
              text: isEs
                ? `${srv.name}: OK (${count} herr., ${res.latencyMs}ms)`
                : `${srv.name}: OK (${count} tools, ${res.latencyMs}ms)`,
              ok: true,
            }
          : { text: `${srv.name}: ${res.error || copy.error}`, ok: false },
      );
      await refreshMcpHubSlice();
    } catch (err) {
      console.warn('[McpHubMiniMod] Failed to test MCP server:', srv.name, err);
      setTestNotice({ text: `${srv.name}: ${err instanceof Error ? err.message : copy.error}`, ok: false });
    } finally {
      setTestingKey(null);
    }
  };

  const handleOpenPluginsSettings = () =>
    dispatchModIntent({ type: 'settings.open', tab: 'plugins' }, intentOpts);
  const handleOpenMarketplace = () => openMarketplace({ pillar: 'plugins', subTab: 'gallery' });

  if (region === 'status-bar' && !isPopover) {
    return (
      <button
        type="button"
        className={`mcphub-statusbar mcphub-tone--${aggregateTone}`}
        data-testid="mcp-hub-statusbar"
        onClick={() =>
          onOpenInDock
            ? onOpenInDock()
            : dispatchModIntent({ type: 'mod.openDock', modId: 'mcp-hub' }, intentOpts)
        }
        title={`${copy.title} · ${copy.subtitle}`}
      >
        <span className="mcphub-dot" aria-hidden="true" />
        <span>MCP</span>
        <span className="mcphub-statusbar__count">
          {mcpSlice.readyCount}/{mcpSlice.totalCount}
        </span>
      </button>
    );
  }

  const addButton = (
    <button
      type="button"
      className={`mcphub-btn ${isPopover ? 'mcphub-btn--primary' : ''}`}
      data-testid="mcp-hub-add-btn"
      aria-expanded={addOpen}
      onClick={handleToggleAdd}
    >
      <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
      <span>{copy.add}</span>
    </button>
  );

  const refreshButton = (
    <button
      type="button"
      className="mcphub-btn mcphub-btn--icon mcphub-btn--ghost"
      aria-label={copy.refreshAria}
      disabled={refreshing}
      onClick={() => void loadServers()}
    >
      <RefreshCw size={14} strokeWidth={1.5} className={refreshing ? 'mcphub-spin' : undefined} aria-hidden="true" />
    </button>
  );

  const filterItems: Array<{ id: McpHubFilter; label: string; count: number; dotTone?: ModTone }> = [
    { id: 'all', label: copy.filterAll, count: mcpSlice.totalCount },
    { id: 'ready', label: copy.filterReady, count: mcpSlice.readyCount, dotTone: 'ok' },
    { id: 'issues', label: copy.filterIssues, count: issuesCount, dotTone: issuesCount > 0 ? issuesTone : undefined },
  ];

  const emptyMessage =
    mcpSlice.servers.length === 0 ? copy.empty : filter === 'ready' ? copy.emptyReady : copy.emptyIssues;

  const content = (
    <div
      className={`mcphub-content ${isPopover ? 'mcphub-content--popover' : 'mcphub-content--dock'}`}
      data-testid="mcp-hub-content"
    >
      {isPopover && orderedServers.length > 0 && (
        <div className="mcphub-summary-line" data-testid="mcp-hub-summary">
          <span>{copy.summaryLine}</span>
        </div>
      )}

      {orderedServers.length > 0 && (
        <div className="mcphub-toolbar">
          <div className="mcphub-filters" role="group" aria-label={copy.title}>
            {filterItems.map((item) => {
              const active = filter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`mcp-hub-filter-${item.id}`}
                  className={`mcphub-filter-pill ${active ? 'mcphub-filter-pill--active' : ''}`}
                  onClick={() => setFilter(item.id)}
                >
                  {item.dotTone && <span className={`mcphub-dot mcphub-tone--${item.dotTone}`} aria-hidden="true" />}
                  <span>{item.label}</span>
                  <span className="mcphub-filter-pill__count">{item.count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {addOpen && (
        <div className="mcphub-add-wrap">
          <section
            className="mcphub-add-card"
            data-testid="add-custom-mcp-modal"
            aria-label={copy.addServerTitle}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                closeQuickForm();
              }
            }}
          >
            <div className="mcphub-add-card__head">
              <h4 className="mcphub-add-card__title">{copy.addServerTitle}</h4>
              <button
                type="button"
                className="mcphub-btn mcphub-btn--icon mcphub-btn--ghost"
                aria-label={copy.closeAddAria}
                disabled={addSubmitting}
                onClick={closeQuickForm}
              >
                <X size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>

            <div className="mcphub-segmented" role="group" aria-label="Transport">
              {(['stdio', 'http'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={addTransport === t}
                  disabled={addSubmitting}
                  className={`mcphub-segmented__btn ${addTransport === t ? 'mcphub-segmented__btn--active' : ''}`}
                  onClick={() => {
                    setAddTransport(t);
                    setAddError(null);
                  }}
                >
                  {t === 'stdio' ? 'Stdio' : 'HTTP'}
                </button>
              ))}
            </div>

            <form className="mcphub-add-form" onSubmit={(e) => void handleQuickSubmit(e)}>
              <div className="mcphub-field">
                <label className="mcphub-field__label" htmlFor="mcphub-quick-name">{copy.nameLabel}</label>
                <input
                  id="mcphub-quick-name"
                  type="text"
                  className="mcphub-input mcphub-input--mono"
                  placeholder="filesystem"
                  value={addName}
                  disabled={addSubmitting}
                  data-testid="mcp-hub-add-name"
                  onChange={(e) => {
                    setAddName(e.currentTarget.value);
                    if (addError) setAddError(null);
                  }}
                />
              </div>

              {addTransport === 'stdio' ? (
                <div className="mcphub-field-row">
                  <div className="mcphub-field">
                    <label className="mcphub-field__label" htmlFor="mcphub-quick-command">{copy.commandLabel}</label>
                    <input
                      id="mcphub-quick-command"
                      type="text"
                      className="mcphub-input mcphub-input--mono"
                      placeholder="npx"
                      value={addCommand}
                      disabled={addSubmitting}
                      data-testid="mcp-hub-add-command"
                      onChange={(e) => {
                        setAddCommand(e.currentTarget.value);
                        if (addError) setAddError(null);
                      }}
                    />
                  </div>
                  <div className="mcphub-field">
                    <label className="mcphub-field__label" htmlFor="mcphub-quick-args">{copy.argsLabel}</label>
                    <input
                      id="mcphub-quick-args"
                      type="text"
                      className="mcphub-input mcphub-input--mono"
                      placeholder="-y @mcp/server"
                      value={addArgs}
                      disabled={addSubmitting}
                      data-testid="mcp-hub-add-args"
                      onChange={(e) => setAddArgs(e.currentTarget.value)}
                    />
                  </div>
                </div>
              ) : (
                <div className="mcphub-field">
                  <label className="mcphub-field__label" htmlFor="mcphub-quick-url">{copy.urlLabel}</label>
                  <input
                    id="mcphub-quick-url"
                    type="url"
                    className="mcphub-input mcphub-input--mono"
                    placeholder="https://example.com/mcp"
                    value={addUrl}
                    disabled={addSubmitting}
                    data-testid="mcp-hub-add-url"
                    onChange={(e) => {
                      setAddUrl(e.currentTarget.value);
                      if (addError) setAddError(null);
                    }}
                  />
                </div>
              )}

              {addError && (
                <div className="mcphub-add-error" role="alert" data-testid="mcp-hub-add-error">
                  <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>{addError}</span>
                </div>
              )}

              <div className="mcphub-add-card__footer">
                <button
                  type="button"
                  className="mcphub-btn mcphub-btn--ghost"
                  data-testid="mcp-hub-add-advanced-btn"
                  disabled={addSubmitting}
                  onClick={() => {
                    setAddOpen(false);
                    setAddError(null);
                    setCustomModalOpen(true);
                  }}
                >
                  {copy.advancedJson}
                </button>
                <div className="mcphub-add-card__submit-group">
                  <button type="button" className="mcphub-btn mcphub-btn--ghost" disabled={addSubmitting} onClick={closeQuickForm}>
                    {copy.cancel}
                  </button>
                  <button type="submit" className="mcphub-btn mcphub-btn--primary" data-testid="mcp-hub-add-submit" disabled={addSubmitting}>
                    {addSubmitting && <Loader2 size={14} strokeWidth={1.5} className="mcphub-spin" aria-hidden="true" />}
                    <span>{addSubmitting ? copy.adding : copy.addServerSubmit}</span>
                  </button>
                </div>
              </div>
            </form>
          </section>
        </div>
      )}

      {testNotice && (
        <div className="mcphub-notice-wrap">
          <div
            className={`mcphub-notice ${testNotice.ok ? 'mcphub-notice--ok' : 'mcphub-notice--error'}`}
            data-testid="mcp-hub-test-notice"
            role="status"
          >
            <span className="mcphub-notice__icon" aria-hidden="true">
              {testNotice.ok ? <CheckCircle2 size={14} strokeWidth={1.5} /> : <AlertCircle size={14} strokeWidth={1.5} />}
            </span>
            <span className="mcphub-notice__text" title={testNotice.text}>{testNotice.text}</span>
            <button type="button" className="mcphub-notice__close" aria-label={copy.dismissAria} onClick={() => setTestNotice(null)}>
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <div className="mcphub-list-wrap">
        {filteredServers.length === 0 ? (
          <div className="mcphub-empty" data-testid="mcp-hub-empty">
            <Plug size={14} strokeWidth={1.5} className="mcphub-empty__icon" aria-hidden="true" />
            <span>{emptyMessage}</span>
            {mcpSlice.servers.length > 0 && filter !== 'all' && (
              <button type="button" className="mcphub-btn mcphub-btn--ghost" onClick={() => setFilter('all')}>
                {copy.showAll}
              </button>
            )}
          </div>
        ) : (
          <ul className="mcphub-list" data-testid="mcp-hub-server-list">
            {filteredServers.map((srv) => {
              const tone: ModTone = srv.status === 'error' ? 'danger' : srv.status === 'needs_config' ? 'warn' : 'ok';
              const isTesting = testingKey === srv.id;
              const metricParts: string[] = [];
              if (srv.toolCount > 0) metricParts.push(copy.toolsLabel(srv.toolCount));
              if (srv.latencyMs != null) metricParts.push(`${srv.latencyMs}ms`);
              const metricText = metricParts.length > 0 ? metricParts.join(' · ') : srv.transport;

              return (
                <li key={srv.id} className="mcphub-row" data-testid={`mcp-hub-server-${srv.name}`}>
                  <div className="mcphub-row__main">
                    <div className="mcphub-row__lead">
                      <span className="mcphub-row__plug" aria-hidden="true"><Plug size={14} strokeWidth={1.5} /></span>
                      <span className={`mcphub-dot mcphub-tone--${tone}`} aria-hidden="true" />
                      <span className="mcphub-row__name" title={srv.name}>{srv.name}</span>
                    </div>
                    {srv.lastError && <span className="mcphub-row__sub" title={srv.lastError}>{srv.lastError}</span>}
                  </div>
                  <div className="mcphub-row__tail">
                    {srv.status === 'needs_config' ? (
                      <span className="mcphub-row__status--warn">{copy.needsConfig}</span>
                    ) : srv.status === 'error' ? (
                      <span className="mcphub-row__status--danger">{copy.error}</span>
                    ) : (
                      <span className="mcphub-row__metrics">{metricText}</span>
                    )}
                    {srv.status === 'needs_config' ? (
                      <button type="button" className="mcphub-row-btn mcphub-row-btn--warn" onClick={handleOpenPluginsSettings}>
                        <Settings2 size={14} strokeWidth={1.5} aria-hidden="true" />
                        <span>{copy.configure}</span>
                      </button>
                    ) : srv.pluginId ? (
                      <button
                        type="button"
                        className="mcphub-row-btn"
                        data-testid={`mcp-hub-test-${srv.name}`}
                        disabled={isTesting}
                        onClick={() => void handleTestServer(srv)}
                      >
                        {isTesting && <Loader2 size={14} strokeWidth={1.5} className="mcphub-spin" aria-hidden="true" />}
                        <span>{copy.test}</span>
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mcphub-footer">
        {isPopover ? (
          <>
            {addButton}
            <div className="mcphub-footer__group">
              {refreshButton}
              <button type="button" className="mcphub-btn" data-testid="mcp-hub-marketplace-btn" onClick={handleOpenMarketplace}>
                <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.marketplace}</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <button type="button" className="mcphub-btn mcphub-btn--ghost" onClick={handleOpenPluginsSettings}>
              <Settings2 size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{copy.openPlugins}</span>
            </button>
            <button type="button" className="mcphub-btn mcphub-btn--ghost" data-testid="mcp-hub-marketplace-btn" onClick={handleOpenMarketplace}>
              <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{copy.marketplace}</span>
            </button>
          </>
        )}
      </div>

      {customModalOpen && (
        <AddCustomMcpModal
          open={customModalOpen}
          onClose={() => setCustomModalOpen(false)}
          onInstalled={async () => {
            await refreshMcpHubSlice();
          }}
        />
      )}
    </div>
  );

  if (isPopover) return content;

  return (
    <PanelShell surface="nested" padded={false} className="mcphub-dock" data-testid="mcp-hub-dock">
      <header className="mcphub-header">
        <div className="mcphub-header__lead">
          <span className="mcphub-header__icon" aria-hidden="true"><Plug size={14} strokeWidth={1.5} /></span>
          <span className="mcphub-header__title">{copy.title}</span>
          {orderedServers.length > 0 && (
            <span className="mcphub-header__summary" data-testid="mcp-hub-summary">{copy.summaryLine}</span>
          )}
        </div>
        <div className="mcphub-header__actions">
          {addButton}
          {refreshButton}
        </div>
      </header>
      {content}
    </PanelShell>
  );
};

export default McpHubMiniMod;
