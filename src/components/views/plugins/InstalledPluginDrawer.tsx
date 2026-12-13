import React, { useEffect, useState } from 'react';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import type { AgentProfile } from '../../../types';
import {
  fetchSidecarLogs,
  getPluginConfig,
  savePluginConfig,
  testPluginMcpServer,
  type PluginConfigFieldStatusDto,
  type PluginManifestFormat,
  type PluginMcpTestResultDto,
  type PluginRecordDto,
  type SidecarStateKind,
  type SidecarStatusSnapshot,
} from '../../../lib/ipc/pluginRuntime';
import { Sheet } from '../../ui/Sheet';
import { AgentAvatar } from '../../AgentAvatar';
import { BrandLogo as EngineBrandLogo, getEngineDisplayName } from '../agents/engineMetadata';
import { ExternalLinkIcon, PuzzleIcon, RefreshIcon } from './pluginIcons';
import { dispatchOpenRightDockSidecar, getPluginSourceLabel } from './InstalledPluginCard';

export interface InstalledPluginDrawerProps {
  plugin: PluginRecordDto | null;
  isOpen: boolean;
  onClose: () => void;
  onToggleEnabled: (dirId: string, enabled: boolean) => Promise<unknown>;
  onSidecarAction: (
    namespacedId: string,
    action: 'start' | 'stop' | 'restart' | 'open',
    viewPath?: string
  ) => Promise<SidecarStatusSnapshot>;
  onFetchLogs?: (namespacedId: string, tailLines?: number) => Promise<string[]>;
  onUninstall: (dirId: string) => Promise<void>;
  onPluginsUpdated?: () => Promise<void> | void;
  agents: AgentProfile[];
  isPluginEnabledForAgent: (agentId: string, pluginId: string) => boolean;
  onTogglePluginForAgent: (agentId: string, pluginId: string, enable: boolean) => Promise<void>;
}

function getFormatLabel(format: PluginManifestFormat, locale?: AppLocale): string {
  switch (format) {
    case 'native':
      return translate(routinesPluginsNotificationsMessages, 'installedFormatNative', undefined, locale);
    case 'claude':
      return translate(routinesPluginsNotificationsMessages, 'installedFormatClaude', undefined, locale);
    case 'cursor':
      return translate(routinesPluginsNotificationsMessages, 'installedFormatCursor', undefined, locale);
    case 'geminiExtension':
      return translate(routinesPluginsNotificationsMessages, 'installedFormatGemini', undefined, locale);
    case 'legacyManifest':
      return translate(routinesPluginsNotificationsMessages, 'installedFormatLegacy', undefined, locale);
  }
}

function getSidecarStateLabel(state: SidecarStateKind, locale?: AppLocale): string {
  switch (state) {
    case 'running':
      return translate(routinesPluginsNotificationsMessages, 'sidecarStateRunning', undefined, locale);
    case 'starting':
      return translate(routinesPluginsNotificationsMessages, 'sidecarStateStarting', undefined, locale);
    case 'unhealthy':
      return translate(routinesPluginsNotificationsMessages, 'sidecarStateUnhealthy', undefined, locale);
    case 'crashed':
      return translate(routinesPluginsNotificationsMessages, 'sidecarStateCrashed', undefined, locale);
    case 'stopping':
      return translate(routinesPluginsNotificationsMessages, 'sidecarStateStopping', undefined, locale);
    case 'stopped':
    default:
      return translate(routinesPluginsNotificationsMessages, 'sidecarStateStopped', undefined, locale);
  }
}

function isSidecarActive(state: SidecarStateKind): boolean {
  return state === 'running' || state === 'starting' || state === 'unhealthy';
}

function safeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function formatDrawerError(err: unknown, locale?: AppLocale): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return translate(routinesPluginsNotificationsMessages, 'installedDrawerActionError', undefined, locale);
}

export const InstalledPluginDrawer: React.FC<InstalledPluginDrawerProps> = ({
  plugin,
  isOpen,
  onClose,
  onToggleEnabled,
  onSidecarAction,
  onFetchLogs,
  onUninstall,
  onPluginsUpdated,
  agents,
  isPluginEnabledForAgent,
  onTogglePluginForAgent,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [logsBySidecar, setLogsBySidecar] = useState<Record<string, string[]>>({});
  const [logsLoading, setLogsLoading] = useState<Record<string, boolean>>({});
  const [logoError, setLogoError] = useState(false);
  const [configFields, setConfigFields] = useState<PluginConfigFieldStatusDto[]>([]);
  const [configDrafts, setConfigDrafts] = useState<Record<string, string>>({});
  const [configLoading, setConfigLoading] = useState(false);
  const [configSavedNotice, setConfigSavedNotice] = useState(false);
  const [mcpTestResults, setMcpTestResults] = useState<Record<string, PluginMcpTestResultDto>>({});
  const [mcpTestingId, setMcpTestingId] = useState<string | null>(null);

  const hasConfigSchema = Boolean(plugin?.configSchema && plugin.configSchema.length > 0);

  useEffect(() => {
    setActionError(null);
    setBusyKey(null);
    setExpandedLogs({});
    setLogsBySidecar({});
    setLogsLoading({});
    setLogoError(false);
    setConfigFields([]);
    setConfigDrafts({});
    setConfigSavedNotice(false);
    setMcpTestResults({});
    setMcpTestingId(null);
  }, [plugin?.dirId, isOpen]);

  useEffect(() => {
    if (!isOpen || !plugin || !hasConfigSchema) return undefined;
    let active = true;
    setConfigLoading(true);
    getPluginConfig(plugin.dirId)
      .then((fields) => {
        if (!active) return;
        setConfigFields(fields);
        const initialDrafts: Record<string, string> = {};
        for (const f of fields) {
          initialDrafts[f.key] = f.secret ? '' : (f.value ?? f.defaultValue ?? '');
        }
        setConfigDrafts(initialDrafts);
        setConfigLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        console.warn('[InstalledPluginDrawer] Failed loading plugin config:', err);
        setActionError(formatDrawerError(err, locale));
        setConfigLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, plugin?.dirId, hasConfigSchema, locale]);

  if (!isOpen || !plugin) return null;

  const title = plugin.displayName || plugin.name;
  const sourceLabel = getPluginSourceLabel(plugin.source, locale);
  const repoUrl = safeExternalUrl(plugin.repository);
  const homeUrl = safeExternalUrl(plugin.homepage);
  const loadLogsFn = onFetchLogs ?? fetchSidecarLogs;

  const handleToggleExtension = async () => {
    setActionError(null);
    setBusyKey('toggle-plugin');
    try {
      await onToggleEnabled(plugin.dirId, !plugin.enabled);
    } catch (err) {
      setActionError(formatDrawerError(err, locale));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSidecarCommand = async (
    sidecar: SidecarStatusSnapshot,
    action: 'start' | 'stop' | 'restart'
  ) => {
    setActionError(null);
    setBusyKey(`${sidecar.namespacedId}:${action}`);
    try {
      await onSidecarAction(sidecar.namespacedId, action);
    } catch (err) {
      setActionError(formatDrawerError(err, locale));
    } finally {
      setBusyKey(null);
    }
  };

  const refreshSidecarLogs = async (namespacedId: string) => {
    setActionError(null);
    setLogsLoading((prev) => ({ ...prev, [namespacedId]: true }));
    try {
      const lines = await loadLogsFn(namespacedId, 200);
      setLogsBySidecar((prev) => ({ ...prev, [namespacedId]: lines }));
    } catch (err) {
      setActionError(formatDrawerError(err, locale));
    } finally {
      setLogsLoading((prev) => ({ ...prev, [namespacedId]: false }));
    }
  };

  const handleToggleLogs = async (namespacedId: string) => {
    const nextExpanded = !expandedLogs[namespacedId];
    setExpandedLogs((prev) => ({ ...prev, [namespacedId]: nextExpanded }));
    if (nextExpanded) await refreshSidecarLogs(namespacedId);
  };

  const handleToggleAgent = async (agentId: string) => {
    setActionError(null);
    const enabled = isPluginEnabledForAgent(agentId, plugin.dirId);
    try {
      await onTogglePluginForAgent(agentId, plugin.dirId, !enabled);
    } catch (err) {
      setActionError(formatDrawerError(err, locale));
    }
  };

  const handleUninstall = async () => {
    if (!plugin.canUninstall || busyKey === 'uninstall') return;
    setActionError(null);
    setBusyKey('uninstall');
    try {
      await onUninstall(plugin.dirId);
      onClose();
    } catch (err) {
      setActionError(formatDrawerError(err, locale));
    } finally {
      setBusyKey(null);
    }
  };

  const effectiveConfigFields: PluginConfigFieldStatusDto[] =
    configFields.length > 0
      ? configFields
      : (plugin.configSchema ?? []).map((schema) => ({
          key: schema.key,
          label: schema.label,
          description: schema.description ?? null,
          placeholder: schema.placeholder ?? null,
          secret: Boolean(schema.secret),
          required: Boolean(schema.required),
          defaultValue: schema.defaultValue ?? null,
          isSet: !(plugin.missingRequiredConfig ?? []).includes(schema.key) && Boolean(schema.defaultValue),
          value: schema.secret ? null : (schema.defaultValue ?? null),
        }));

  const handleSaveConfig = async () => {
    if (busyKey === 'save-config') return;
    setActionError(null);
    setConfigSavedNotice(false);
    setBusyKey('save-config');
    try {
      const valuesToSave: Record<string, string> = {};
      for (const field of effectiveConfigFields) {
        const draft = configDrafts[field.key] ?? '';
        if (field.secret) {
          if (draft.trim().length > 0) {
            valuesToSave[field.key] = draft;
          }
        } else {
          valuesToSave[field.key] = draft;
        }
      }
      const res = await savePluginConfig(plugin.dirId, valuesToSave);
      setConfigFields(res.fields);
      const nextDrafts: Record<string, string> = {};
      for (const f of res.fields) {
        nextDrafts[f.key] = f.secret ? '' : (f.value ?? f.defaultValue ?? '');
      }
      setConfigDrafts(nextDrafts);
      setConfigSavedNotice(true);
      await onPluginsUpdated?.();
    } catch (err) {
      console.warn('[InstalledPluginDrawer] Failed saving plugin config:', err);
      setActionError(formatDrawerError(err, locale));
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearConfigKey = async (key: string) => {
    if (busyKey === 'save-config') return;
    setActionError(null);
    setConfigSavedNotice(false);
    setBusyKey('save-config');
    try {
      const res = await savePluginConfig(plugin.dirId, {}, [key]);
      setConfigFields(res.fields);
      setConfigDrafts((prev) => ({ ...prev, [key]: '' }));
      setConfigSavedNotice(true);
      await onPluginsUpdated?.();
    } catch (err) {
      console.warn('[InstalledPluginDrawer] Failed clearing plugin config key:', err);
      setActionError(formatDrawerError(err, locale));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestMcpServer = async (serverId: string) => {
    setActionError(null);
    setMcpTestingId(serverId);
    try {
      const res = await testPluginMcpServer(serverId);
      setMcpTestResults((prev) => ({ ...prev, [serverId]: res }));
    } catch (err) {
      console.warn('[InstalledPluginDrawer] Failed testing MCP server:', err);
      setMcpTestResults((prev) => ({
        ...prev,
        [serverId]: {
          serverId,
          ok: false,
          transport: 'unknown',
          toolCount: null,
          latencyMs: 0,
          error: formatDrawerError(err, locale),
        },
      }));
    } finally {
      setMcpTestingId(null);
    }
  };

  return (
    <Sheet
      open={isOpen}
      onCancel={onClose}
      width={620}
      title={title}
      secondary={{ label: t('commonClose'), onClick: onClose }}
      description={
        <div className="installed-drawer__header-meta">
          <div className="installed-drawer__header-badges">
            <span aria-hidden="true" className="installed-plugin-card__tile">
              {plugin.logoDataUri && !logoError ? (
                <img
                  alt=""
                  className="installed-plugin-card__logo"
                  src={plugin.logoDataUri}
                  onError={() => setLogoError(true)}
                />
              ) : (
                <PuzzleIcon size={16} />
              )}
            </span>
            {plugin.version ? (
              <span className="installed-drawer__chip installed-drawer__chip--mono">{plugin.version}</span>
            ) : null}
            <span className={`installed-plugin-card__source installed-plugin-card__source--${plugin.source}`}>
              {sourceLabel}
            </span>
            <span className="installed-drawer__chip">{getFormatLabel(plugin.format, locale)}</span>
          </div>

          <div className="installed-drawer__header-switch">
            <span className={`installed-drawer__status-pill${plugin.enabled ? ' installed-drawer__status-pill--active' : ''}`}>
              <i aria-hidden="true" className="installed-drawer__status-dot" />
              {plugin.enabled ? t('installedDrawerEnabled') : t('installedDrawerDisabled')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={plugin.enabled}
              aria-label={
                plugin.enabled
                  ? t('installedCardDisableAria', { title })
                  : t('installedCardEnableAria', { title })
              }
              className="ui-switch"
              disabled={busyKey === 'toggle-plugin'}
              onClick={handleToggleExtension}
            >
              <span className="ui-switch__knob" />
            </button>
          </div>
        </div>
      }
    >
      <div className="installed-drawer">
        {actionError ? (
          <div role="alert" className="installed-drawer__error">
            <span>{actionError}</span>
          </div>
        ) : null}

        <section className="installed-drawer__section">
          <h3 className="installed-drawer__section-title">{t('installedDrawerOverviewTitle')}</h3>
          <p className="installed-drawer__description">
            {plugin.description || t('installedDrawerNoManifestDesc')}
          </p>

          <dl className="installed-drawer__meta-grid">
            {plugin.author ? (
              <div className="installed-drawer__meta-item">
                <dt>{t('installedDrawerAuthorLabel')}</dt>
                <dd>{plugin.author}</dd>
              </div>
            ) : null}
            {plugin.license ? (
              <div className="installed-drawer__meta-item">
                <dt>{t('installedDrawerLicenseLabel')}</dt>
                <dd>{plugin.license}</dd>
              </div>
            ) : null}
            <div className="installed-drawer__meta-item installed-drawer__meta-item--wide">
              <dt>{t('installedDrawerPathLabel')}</dt>
              <dd className="installed-drawer__mono-value" title={plugin.rootPath}>
                {plugin.rootPath}
              </dd>
            </div>
          </dl>

          {repoUrl || homeUrl ? (
            <div className="installed-drawer__links">
              {repoUrl ? (
                <a href={repoUrl} target="_blank" rel="noreferrer" className="installed-drawer__link">
                  <span>{t('installedDrawerRepoLink')}</span>
                  <ExternalLinkIcon size={12} />
                </a>
              ) : null}
              {homeUrl ? (
                <a href={homeUrl} target="_blank" rel="noreferrer" className="installed-drawer__link">
                  <span>{t('installedDrawerWebLink')}</span>
                  <ExternalLinkIcon size={12} />
                </a>
              ) : null}
            </div>
          ) : null}

          {plugin.keywords.length > 0 ? (
            <div className="installed-drawer__tags">
              {plugin.keywords.map((kw) => (
                <span key={kw} className="installed-drawer__tag">{kw}</span>
              ))}
            </div>
          ) : null}

          {plugin.suggestedPrompts.length > 0 ? (
            <div className="installed-drawer__prompts">
              <span className="installed-drawer__sublabel">{t('installedDrawerPromptsLabel')}</span>
              <ul className="installed-drawer__prompt-list">
                {plugin.suggestedPrompts.map((prompt) => (
                  <li key={prompt} className="installed-drawer__prompt-item">{prompt}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        {hasConfigSchema ? (
          <section className="installed-drawer__section" data-testid="installed-drawer-config-section">
            <h3 className="installed-drawer__section-title">{t('installedDrawerConfigTitle')}</h3>
            {configLoading ? (
              <p className="installed-drawer__empty">{t('installedDrawerConfigLoading')}</p>
            ) : (
              <div className="installed-drawer__config-card">
                {effectiveConfigFields.map((field) => {
                  const inputId = `plugin-cfg-${plugin.dirId}-${field.key}`;
                  const placeholder =
                    field.secret && field.isSet
                      ? t('installedDrawerConfigKeepSecretPlaceholder')
                      : field.placeholder ?? '';
                  return (
                    <div key={field.key} className="installed-drawer__config-field">
                      <div className="installed-drawer__config-head">
                        <label htmlFor={inputId} className="installed-drawer__config-label">
                          {field.label}
                        </label>
                        <div className="installed-drawer__mcp-badges">
                          {field.required ? (
                            <span className="installed-drawer__chip">
                              {t('installedDrawerConfigRequired')}
                            </span>
                          ) : null}
                          {field.isSet ? (
                            <span
                              className="installed-drawer__chip installed-drawer__chip--ok"
                              data-testid={`plugin-cfg-status-${field.key}`}
                            >
                              {t('installedDrawerConfigSet')}
                            </span>
                          ) : field.required ? (
                            <span
                              className="installed-drawer__chip installed-drawer__chip--warn"
                              data-testid={`plugin-cfg-status-${field.key}`}
                            >
                              {t('installedDrawerConfigMissing')}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {field.description ? (
                        <p className="installed-drawer__config-desc">{field.description}</p>
                      ) : null}
                      <div className="installed-drawer__config-input-row">
                        <input
                          id={inputId}
                          type={field.secret ? 'password' : 'text'}
                          className="install-plugin-modal__input"
                          value={configDrafts[field.key] ?? ''}
                          placeholder={placeholder}
                          autoComplete="off"
                          disabled={busyKey === 'save-config'}
                          onChange={(e) => {
                            setConfigSavedNotice(false);
                            setConfigDrafts((prev) => ({
                              ...prev,
                              [field.key]: e.target.value,
                            }));
                          }}
                          data-testid={`plugin-cfg-input-${field.key}`}
                        />
                        {field.isSet ? (
                          <button
                            type="button"
                            className="secondary-button installed-drawer__action-btn"
                            disabled={busyKey === 'save-config'}
                            onClick={() => handleClearConfigKey(field.key)}
                            data-testid={`plugin-cfg-clear-${field.key}`}
                          >
                            {t('installedDrawerConfigClear')}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                <div className="installed-drawer__config-footer">
                  <button
                    type="button"
                    className="primary-button installed-drawer__config-save-btn"
                    disabled={busyKey === 'save-config'}
                    onClick={handleSaveConfig}
                    data-testid="plugin-cfg-save-btn"
                  >
                    {busyKey === 'save-config'
                      ? t('installedDrawerConfigSaving')
                      : t('installedDrawerConfigSave')}
                  </button>
                  {configSavedNotice ? (
                    <span
                      className="installed-drawer__config-saved"
                      data-testid="plugin-cfg-saved-notice"
                    >
                      {t('installedDrawerConfigSaved')}
                    </span>
                  ) : null}
                </div>
              </div>
            )}
          </section>
        ) : null}

        <section className="installed-drawer__section">
          <h3 className="installed-drawer__section-title">
            {t('installedDrawerSidecarsTitle', { count: plugin.sidecars.length })}
          </h3>
          {plugin.sidecars.length === 0 ? (
            <p className="installed-drawer__empty">{t('installedDrawerNoSidecars')}</p>
          ) : (
            <div className="installed-drawer__list">
              {plugin.sidecars.map((sidecar) => {
                const active = isSidecarActive(sidecar.state);
                const logsOpen = Boolean(expandedLogs[sidecar.namespacedId]);
                const logs = logsBySidecar[sidecar.namespacedId] ?? [];
                const isBusy = busyKey?.startsWith(`${sidecar.namespacedId}:`) ?? false;

                return (
                  <div key={sidecar.namespacedId} className="installed-drawer__sidecar-card">
                    <div className="installed-drawer__sidecar-head">
                      <div className="installed-drawer__sidecar-copy">
                        <strong>{sidecar.displayName || sidecar.sidecarId}</strong>
                        <span className="installed-drawer__sidecar-id">
                          {sidecar.namespacedId}
                          {sidecar.proxyPort ? ` · :${sidecar.proxyPort}` : ''}
                        </span>
                      </div>
                      <span className={`installed-drawer__state-badge installed-drawer__state-badge--${sidecar.state}`}>
                        <i aria-hidden="true" className="installed-drawer__status-dot" />
                        {getSidecarStateLabel(sidecar.state, locale)}
                      </span>
                    </div>

                    {sidecar.description ? (
                      <p className="installed-drawer__sidecar-desc">{sidecar.description}</p>
                    ) : null}
                    {sidecar.lastError ? (
                      <p className="installed-drawer__sidecar-err">{sidecar.lastError}</p>
                    ) : null}

                    <div className="installed-drawer__sidecar-actions">
                      {sidecar.hasWebUi && plugin.enabled ? (
                        <button
                          type="button"
                          className="primary-button installed-drawer__action-btn"
                          onClick={() => {
                            dispatchOpenRightDockSidecar(sidecar);
                            onClose();
                          }}
                        >
                          {t('installedCardOpenPanel')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="secondary-button installed-drawer__action-btn"
                        disabled={!plugin.enabled || isBusy}
                        title={plugin.enabled ? undefined : t('installedDrawerEnableToControlSidecar')}
                        onClick={() => handleSidecarCommand(sidecar, active ? 'stop' : 'start')}
                      >
                        {active ? t('installedDrawerSidecarStop') : t('installedDrawerSidecarStart')}
                      </button>
                      <button
                        type="button"
                        className="secondary-button installed-drawer__action-btn"
                        disabled={!plugin.enabled || isBusy}
                        onClick={() => handleSidecarCommand(sidecar, 'restart')}
                      >
                        {t('installedDrawerSidecarRestart')}
                      </button>
                      <button
                        type="button"
                        className="ghost-button installed-drawer__action-btn"
                        aria-expanded={logsOpen}
                        onClick={() => handleToggleLogs(sidecar.namespacedId)}
                      >
                        {logsOpen ? t('installedDrawerHideLogs') : t('installedDrawerShowLogs')}
                      </button>
                    </div>

                    {logsOpen ? (
                      <div className="installed-drawer__logs-panel">
                        <div className="installed-drawer__logs-bar">
                          <span title={sidecar.logPath}>{sidecar.logPath}</span>
                          <button
                            type="button"
                            className="ghost-button installed-drawer__logs-refresh"
                            disabled={Boolean(logsLoading[sidecar.namespacedId])}
                            onClick={() => refreshSidecarLogs(sidecar.namespacedId)}
                          >
                            <RefreshIcon size={12} />
                            <span>{t('commonRefresh')}</span>
                          </button>
                        </div>
                        <pre className="installed-drawer__logs-pre">
                          {logsLoading[sidecar.namespacedId]
                            ? t('installedDrawerLoadingLogs')
                            : logs.length > 0
                              ? logs.join('\n')
                              : t('installedDrawerNoLogs')}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="installed-drawer__section">
          <h3 className="installed-drawer__section-title">{t('installedDrawerCapabilitiesTitle')}</h3>
          <div className="installed-drawer__cap-grid">
            <div className="installed-drawer__cap-block">
              <span className="installed-drawer__sublabel">
                {t('installedDrawerSkillsTitle', { count: plugin.skills.length })}
              </span>
              {plugin.skills.length === 0 ? (
                <p className="installed-drawer__empty">{t('installedDrawerNoSkills')}</p>
              ) : (
                <ul className="installed-drawer__cap-list">
                  {plugin.skills.map((skill) => (
                    <li key={skill.id} className="installed-drawer__cap-item">
                      <strong>{skill.name}</strong>
                      {skill.description ? <small>{skill.description}</small> : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="installed-drawer__cap-block">
              <span className="installed-drawer__sublabel">
                {t('installedDrawerMcpTitle', { count: plugin.mcpServers.length })}
              </span>
              {plugin.mcpServers.length === 0 ? (
                <p className="installed-drawer__empty">{t('installedDrawerNoMcp')}</p>
              ) : (
                <ul className="installed-drawer__cap-list">
                  {plugin.mcpServers.map((mcp) => {
                    const probe = mcpTestResults[mcp.id];
                    const isTesting = mcpTestingId === mcp.id;
                    return (
                      <li key={mcp.id} className="installed-drawer__mcp-item">
                        <div className="installed-drawer__cap-row">
                          <span>{mcp.id}</span>
                          <div className="installed-drawer__mcp-badges">
                            {mcp.needsConfig ? (
                              <span
                                className="installed-drawer__chip installed-drawer__chip--warn"
                                data-testid={`plugin-mcp-needs-config-${mcp.id}`}
                              >
                                {t('installedDrawerMcpNeedsConfig')}
                              </span>
                            ) : null}
                            <span className="installed-drawer__chip">{mcp.transport}</span>
                          </div>
                        </div>
                        <div className="installed-drawer__mcp-probe">
                          <button
                            type="button"
                            className="secondary-button installed-drawer__action-btn"
                            disabled={!plugin.enabled || isTesting}
                            onClick={() => handleTestMcpServer(mcp.id)}
                            data-testid={`plugin-mcp-test-${mcp.id}`}
                          >
                            {isTesting
                              ? t('installedDrawerMcpTestingBtn')
                              : t('installedDrawerMcpTestBtn')}
                          </button>
                          {probe ? (
                            <span
                              className={`installed-drawer__mcp-result ${
                                probe.ok
                                  ? 'installed-drawer__mcp-result--ok'
                                  : 'installed-drawer__mcp-result--err'
                              }`}
                              data-testid={`plugin-mcp-result-${mcp.id}`}
                            >
                              {probe.ok
                                ? t('installedDrawerMcpTestConnected', {
                                    tools: probe.toolCount ?? 0,
                                    ms: probe.latencyMs,
                                  })
                                : t('installedDrawerMcpTestFailed', {
                                    ms: probe.latencyMs,
                                    error:
                                      probe.error ??
                                      probe.message ??
                                      t('installedDrawerActionError'),
                                  })}
                            </span>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="installed-drawer__cap-block">
              <span className="installed-drawer__sublabel">
                {t('installedDrawerRulesTitle', { count: plugin.ruleNames.length })}
              </span>
              {plugin.ruleNames.length === 0 ? (
                <p className="installed-drawer__empty">{t('installedDrawerNoRules')}</p>
              ) : (
                <div className="installed-drawer__tags">
                  {plugin.ruleNames.map((rule) => (
                    <span key={rule} className="installed-drawer__tag">{rule}</span>
                  ))}
                </div>
              )}
            </div>

            <div className="installed-drawer__cap-block">
              <span className="installed-drawer__sublabel">
                {t('installedDrawerProfilesTitle', { count: plugin.agentSlugs.length })}
              </span>
              <div className="installed-drawer__tags">
                <span className={`installed-drawer__tag${plugin.hasHooks ? ' installed-drawer__tag--accent' : ''}`}>
                  {plugin.hasHooks ? t('installedDrawerHooksActive') : t('installedDrawerHooksNone')}
                </span>
                {plugin.agentSlugs.map((slug) => (
                  <span key={slug} className="installed-drawer__tag">{slug}</span>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="installed-drawer__section">
          <h3 className="installed-drawer__section-title">
            {t('installedDrawerAgentsTitle', { count: agents.length })}
          </h3>
          {agents.length === 0 ? (
            <p className="installed-drawer__empty">{t('pluginDetailsAgentsEmpty')}</p>
          ) : (
            <div className="installed-drawer__list">
              {agents.map((agent) => {
                const enabledForAgent = isPluginEnabledForAgent(agent.id, plugin.dirId);
                const engineName = getEngineDisplayName(agent.engine);
                return (
                  <div key={agent.id} className="installed-drawer__agent-row">
                    <div className="installed-drawer__agent-info">
                      <AgentAvatar id={agent.id} name={agent.name} avatar={agent.avatar} size={28} />
                      <div>
                        <strong className="installed-drawer__agent-name">{agent.name}</strong>
                        <div className="installed-drawer__agent-engine">
                          <EngineBrandLogo engine={agent.engine} size={14} label={engineName} />
                          <span>{engineName}</span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label={t('pluginDetailsEnableForAgentAria', {
                        plugin: title,
                        agent: agent.name,
                      })}
                      aria-checked={enabledForAgent}
                      className="ui-switch"
                      onClick={() => handleToggleAgent(agent.id)}
                    >
                      <span className="ui-switch__knob" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <footer className="installed-drawer__footer-zone">
          <button
            type="button"
            className="danger-button installed-drawer__uninstall-btn"
            disabled={!plugin.canUninstall || busyKey === 'uninstall'}
            title={
              plugin.canUninstall
                ? t('installedDrawerUninstallTitle')
                : t('installedDrawerReadonlyTitle')
            }
            onClick={handleUninstall}
          >
            {busyKey === 'uninstall'
              ? t('installedDrawerUninstallingBtn')
              : t('installedDrawerUninstallBtn')}
          </button>
          {!plugin.canUninstall ? (
            <span className="installed-drawer__readonly-note">
              {t('installedDrawerReadonlyNote', { source: sourceLabel })}
            </span>
          ) : null}
        </footer>
      </div>
    </Sheet>
  );
};
