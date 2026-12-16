import React, { useState, useEffect, useMemo } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import { useMessages } from '../../../../lib/i18n';
import { agentConfigSkillsMessages } from '../../../../lib/i18n/messages/agentConfigSkills';
import { usePluginConnections } from '../../plugins/usePluginConnections';
import { getEngineDisplayName } from '../engineMetadata';
import { engineToChatProvider } from '../../chat/types';
import { PuzzleIcon } from '../agentIcons';

export interface AgentMcpSectionProps {
  engine: string;
  disabledPluginIds: string[];
  readOnly?: boolean;
  saving?: boolean;
  onToggleServer: (serverId: string) => void;
}

export interface McpServerItem {
  id: string;
  name: string;
  provider: string;
  providerLabel: string;
  transport?: string;
  status?: string;
  builtin?: boolean;
  pluginId?: string;
  description?: string;
  toolCount?: number;
  tools?: string[];
  providers?: string[];
}

/** Normalizes an MCP server ID/name to a canonical lowercase comparison key. */
export function canonicalMcpKey(raw: string): string {
  let normalized = raw
    .trim()
    .toLowerCase()
    .replace(/^mcp:[^:]+:/, '')
    .trim();
  const doubledMatch = normalized.match(/^(.+)_\1$/);
  if (doubledMatch) {
    normalized = doubledMatch[1];
  }
  return normalized;
}

/** Detects ephemeral hashed Antigravity MCP cache names (`_<8hex>`). */
export function isHashedSessionMcpName(name: string): boolean {
  return /_[0-9a-f]{8}$/i.test(name.trim());
}

function collapseDoubledName(name: string): string {
  const trimmed = name.trim();
  const match = trimmed.match(/^(.+)_\1$/i);
  return match ? match[1] : trimmed;
}

function isCleanMcpIdentifier(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const withoutPrefix = trimmed.replace(/^mcp:[^:]+:/i, '').trim();
  return !/^(.+)_\1$/i.test(withoutPrefix) && !/^mcp:[^:]+:/i.test(trimmed);
}

/** Finds the stored `disabledPluginIds` entry matching a server by exact ID, canonical key, or pluginId. */
export function findMatchingDisabledId(
  server: Pick<McpServerItem, 'id' | 'name' | 'pluginId'>,
  disabledPluginIds: string[]
): string | undefined {
  if (!Array.isArray(disabledPluginIds) || disabledPluginIds.length === 0) {
    return undefined;
  }
  const exact = disabledPluginIds.find((id) => id === server.id);
  if (exact !== undefined) return exact;

  const idKey = canonicalMcpKey(server.id || '');
  const nameKey = canonicalMcpKey(server.name || '');
  const pluginKey = server.pluginId ? canonicalMcpKey(server.pluginId) : '';

  return disabledPluginIds.find((disabledId) => {
    const disabledKey = canonicalMcpKey(disabledId);
    if (!disabledKey) return false;
    return (
      (idKey && disabledKey === idKey) ||
      (nameKey && disabledKey === nameKey) ||
      (pluginKey && disabledKey === pluginKey)
    );
  });
}

export function isMcpServerDisabled(
  server: Pick<McpServerItem, 'id' | 'name' | 'pluginId'>,
  disabledPluginIds: string[]
): boolean {
  return findMatchingDisabledId(server, disabledPluginIds) !== undefined;
}

export const AgentMcpSection: React.FC<AgentMcpSectionProps> = ({
  engine,
  disabledPluginIds,
  readOnly = false,
  saving = false,
  onToggleServer,
}) => {
  const { t } = useMessages(agentConfigSkillsMessages);
  const [allMcpServers, setAllMcpServers] = useState<McpServerItem[]>([]);
  const [mcpScope, setMcpScope] = useState<'provider' | 'all'>('provider');
  const [expandedMcpId, setExpandedMcpId] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const loadServers = () => {
      invokeCommand<{ allServers?: McpServerItem[]; servers?: McpServerItem[] }>('list_provider_mcp_servers', {})
        .then((res) => {
          if (!mounted || !res) return;
          const list = Array.isArray(res.allServers)
            ? res.allServers
            : Array.isArray(res.servers)
              ? res.servers
              : [];
          setAllMcpServers(list);
        })
        .catch((err) => {
          console.warn('[AgentMcpSection] Failed to list provider MCP servers:', err);
        });
    };
    loadServers();
    const onPluginsUpdated = () => loadServers();
    if (typeof window !== 'undefined') {
      window.addEventListener('kite:plugins-updated', onPluginsUpdated);
    }
    return () => {
      mounted = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('kite:plugins-updated', onPluginsUpdated);
      }
    };
  }, []);

  const currentChatProvider = engineToChatProvider(engine);
  const { connections: pluginConnections } = usePluginConnections();

  const combinedMcpServers = useMemo(() => {
    const dedupedByCanonical = new Map<string, McpServerItem>();

    for (const rawSrv of allMcpServers) {
      const srvId = String(rawSrv.id ?? '');
      const srvName = String(rawSrv.name ?? '');
      if (isHashedSessionMcpName(srvName) || isHashedSessionMcpName(srvId)) {
        continue;
      }

      const canonicalKey = canonicalMcpKey(srvId) || canonicalMcpKey(srvName);
      if (!canonicalKey) continue;

      const cleanName = collapseDoubledName(srvName || srvId);
      const rawTools = Array.isArray(rawSrv.tools) ? rawSrv.tools : [];
      const rawToolCount = typeof rawSrv.toolCount === 'number' ? rawSrv.toolCount : rawTools.length;
      const existing = dedupedByCanonical.get(canonicalKey);

      if (!existing) {
        dedupedByCanonical.set(canonicalKey, {
          ...rawSrv,
          id: srvId,
          name: cleanName,
          tools: rawTools,
          toolCount: Math.max(rawToolCount, rawTools.length),
          providers: rawSrv.provider ? [rawSrv.provider] : [],
        });
        continue;
      }

      const mergedTools = Array.from(new Set([...(existing.tools ?? []), ...rawTools]));
      const mergedToolCount = Math.max(existing.toolCount ?? 0, rawToolCount, mergedTools.length);
      const mergedProviders = Array.from(
        new Set([...(existing.providers ?? []), existing.provider, rawSrv.provider].filter(Boolean))
      );

      const preferIncomingName =
        isCleanMcpIdentifier(srvName) && !isCleanMcpIdentifier(existing.name);
      const preferIncomingId =
        !/^(.+)_\1$/i.test(srvId.replace(/^mcp:[^:]+:/i, '')) &&
        /^(.+)_\1$/i.test(existing.id.replace(/^mcp:[^:]+:/i, ''));

      dedupedByCanonical.set(canonicalKey, {
        ...existing,
        id: preferIncomingId ? srvId : existing.id,
        name: preferIncomingName ? cleanName : existing.name,
        pluginId: existing.pluginId || rawSrv.pluginId,
        builtin: Boolean(existing.builtin || rawSrv.builtin),
        description: existing.description || rawSrv.description,
        tools: mergedTools,
        toolCount: mergedToolCount,
        providers: mergedProviders,
      });
    }

    const dedupedServers = Array.from(dedupedByCanonical.values());
    const existingIds = new Set(dedupedServers.map((s) => s.id));
    const existingCanonicalKeys = new Set<string>();
    const existingPluginIds = new Set<string>();

    for (const s of dedupedServers) {
      const idKey = canonicalMcpKey(s.id);
      const nameKey = canonicalMcpKey(s.name);
      if (idKey) existingCanonicalKeys.add(idKey);
      if (nameKey) existingCanonicalKeys.add(nameKey);
      if (s.pluginId) existingPluginIds.add(s.pluginId.trim().toLowerCase());
    }

    const uniquePluginServers: McpServerItem[] = [];

    for (const c of pluginConnections) {
      if (c.state !== 'connected') continue;
      const connIdLower = c.id.trim().toLowerCase();
      const connCanonical = canonicalMcpKey(c.id);
      const prefixToken = `${connIdLower}_`;
      const canonicalPrefixToken = `${connCanonical}_`;

      const isAlreadyPresent =
        existingIds.has(c.id) ||
        existingCanonicalKeys.has(connCanonical) ||
        existingPluginIds.has(connIdLower) ||
        Array.from(existingCanonicalKeys).some(
          (k) => k.startsWith(prefixToken) || (connCanonical && k.startsWith(canonicalPrefixToken))
        );

      if (isAlreadyPresent) {
        for (const s of dedupedServers) {
          const sIdKey = canonicalMcpKey(s.id);
          const sNameKey = canonicalMcpKey(s.name);
          const sPluginLower = s.pluginId?.trim().toLowerCase();
          const matchesConn =
            s.id === c.id ||
            sIdKey === connCanonical ||
            sNameKey === connCanonical ||
            sPluginLower === connIdLower ||
            sIdKey.startsWith(prefixToken) ||
            sNameKey.startsWith(prefixToken);
          if (matchesConn) {
            const nextProviders = new Set([...(s.providers ?? []), s.provider, 'kite'].filter(Boolean));
            s.providers = Array.from(nextProviders);
          }
        }
        continue;
      }

      uniquePluginServers.push({
        id: c.id,
        name: c.id,
        provider: 'kite',
        providerLabel: t('mcpKitePluginLabel'),
        description: c.account
          ? `${t('mcpConnectedPlugin')} (${c.account})`
          : t('mcpConnectedPlugin'),
        builtin: false,
        pluginId: c.id,
        toolCount: 0,
        tools: [],
        providers: ['kite'],
      });
    }

    return [...dedupedServers, ...uniquePluginServers];
  }, [allMcpServers, pluginConnections, t]);

  const providerScopedServers = useMemo(
    () =>
      combinedMcpServers.filter((srv) => {
        if (srv.provider === engine || srv.provider === currentChatProvider || srv.provider === 'kite') {
          return true;
        }
        return (
          Array.isArray(srv.providers) &&
          (srv.providers.includes(engine) ||
            srv.providers.includes(currentChatProvider) ||
            srv.providers.includes('kite'))
        );
      }),
    [combinedMcpServers, engine, currentChatProvider]
  );

  const visibleMcpServers = mcpScope === 'all' ? combinedMcpServers : providerScopedServers;

  return (
    <section className="agent-setting-group">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <h2 className="agent-setting-label" style={{ margin: 0 }}>{t('mcpHeading')}</h2>
        {combinedMcpServers.length > 0 && (
          <div style={{ display: 'inline-flex', gap: '4px', background: 'var(--chip-fill)', padding: '2px', borderRadius: 'var(--vl-radius-sm, 6px)', border: '1px solid var(--block-stroke)' }}>
            <button
              type="button"
              className={`secondary-button ${mcpScope === 'provider' ? 'choice-pill--selected' : ''}`}
              style={{ fontSize: '11px', padding: '2px 8px', height: 'var(--vl-control-sm, 26px)', borderRadius: 'var(--vl-radius-xs, 4px)' }}
              onClick={() => setMcpScope('provider')}
            >
              {getEngineDisplayName(engine)} ({providerScopedServers.length})
            </button>
            <button
              type="button"
              className={`secondary-button ${mcpScope === 'all' ? 'choice-pill--selected' : ''}`}
              style={{ fontSize: '11px', padding: '2px 8px', height: 'var(--vl-control-sm, 26px)', borderRadius: 'var(--vl-radius-xs, 4px)' }}
              onClick={() => setMcpScope('all')}
            >
              {t('mcpAllProviders', { count: combinedMcpServers.length })}
            </button>
          </div>
        )}
      </div>

      {visibleMcpServers.length === 0 ? (
        <div className="ui-card agent-settings__readonly-row agent-settings__empty-row">
          <PuzzleIcon size={14} />
          <span>{t('mcpEmpty')}</span>
        </div>
      ) : (
        <div className="ui-card agent-settings__rows">
          {visibleMcpServers.map((srv) => {
            const matchingDisabledId = findMatchingDisabledId(srv, disabledPluginIds);
            const isEnabled = matchingDisabledId === undefined;
            const isExpanded = expandedMcpId === srv.id;
            const tools = Array.isArray(srv.tools) ? srv.tools : [];
            return (
              <div key={srv.id} style={{ borderBottom: '1px solid var(--block-stroke)' }}>
                <div className="agent-settings__row" style={{ borderBottom: 'none' }}>
                  <span className="agent-settings__row-copy" style={{ minWidth: 0 }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <strong>{srv.name}</strong>
                      <span
                        style={{
                          fontSize: '10px',
                          padding: '1px 6px',
                          borderRadius: 'var(--pill-radius, 9999px)',
                          background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                          color: 'var(--accent)',
                          fontWeight: 600,
                        }}
                      >
                        {srv.providerLabel || srv.provider}
                      </span>
                      {typeof srv.toolCount === 'number' && srv.toolCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpandedMcpId(isExpanded ? null : srv.id)}
                          style={{
                            fontSize: '10px',
                            padding: '1px 6px',
                            borderRadius: 'var(--pill-radius, 9999px)',
                            background: 'var(--chip-fill)',
                            border: '1px solid var(--block-stroke)',
                            color: 'var(--text-secondary)',
                            cursor: 'pointer',
                          }}
                          title={t('mcpInspectToolsTitle')}
                        >
                          {t('mcpToolsCount', { count: srv.toolCount })} {isExpanded ? '▴' : '▾'}
                        </button>
                      )}
                    </span>
                    <small>{srv.description || t('mcpNativeFallback')}</small>
                  </span>
                  <span className="agent-settings__control">
                    <button
                      type="button"
                      role="switch"
                      aria-label={t('mcpEnableServerAria', { name: srv.name })}
                      aria-checked={isEnabled}
                      className="ui-switch"
                      disabled={readOnly || saving}
                      onClick={() => onToggleServer(isEnabled ? srv.id : (matchingDisabledId ?? srv.id))}
                    >
                      <span aria-hidden="true" className="ui-switch__knob" />
                    </button>
                  </span>
                </div>
                {isExpanded && tools.length > 0 && (
                  <div
                    style={{
                      padding: '0 14px 10px 14px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '4px',
                    }}
                  >
                    {tools.slice(0, 36).map((t) => (
                      <code
                        key={t}
                        style={{
                          fontSize: '10px',
                          padding: '2px 6px',
                          borderRadius: 'var(--vl-radius-xs, 4px)',
                          background: 'var(--chip-fill)',
                          border: '1px solid var(--block-stroke)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {t}
                      </code>
                    ))}
                    {tools.length > 36 && (
                      <small style={{ fontSize: '10px', color: 'var(--text-tertiary)', alignSelf: 'center' }}>
                        {t('mcpMoreTools', { count: tools.length - 36 })}
                      </small>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <p className="agent-setting-hint">
        {t('mcpHint', { provider: getEngineDisplayName(engine) })}
      </p>
    </section>
  );
};
