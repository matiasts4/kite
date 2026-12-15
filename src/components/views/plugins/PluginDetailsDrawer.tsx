import React, { useState, useEffect } from 'react';
import { useMessages } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import type { ActivePlugin, OfficialPlugin, PluginAction, PluginCategory, PluginConfig, PluginConnection } from './types';
import type { AgentProfile } from '../../../types';
import { Sheet } from '../../ui/Sheet';
import { SettingsInlineSubview } from '../settings/settingsNavigation';
import { BrandLogo } from './PluginCard';
import { BrandLogo as EngineBrandLogo, getEngineDisplayName, getEngineVendor } from '../agents/engineMetadata';
import { AgentAvatar } from '../../AgentAvatar';
import { invokeCommand } from '../../../lib/ipc';
import { getMcpHostEngineKeys, useProviderRegistry } from '../../../lib/providers/providerRegistry';
import {
  ShieldIcon,
  KeyIcon,
  ExternalLinkIcon,
  CheckIcon,
  LockIcon,
} from './pluginIcons';

export const getSupportedMcpEngines = getMcpHostEngineKeys;

export interface PluginDetailsDrawerProps {
  plugin: OfficialPlugin | ActivePlugin | null;
  isOpen: boolean;
  onClose: () => void;
  presentation?: 'modal' | 'inline';
  onToggleStatus?: (plugin: any) => void;
  onSaveConfig?: (pluginId: string, config: PluginConfig) => void;
  onAction?: (id: string, action: PluginAction) => void;
  connection?: PluginConnection | null;
  agents?: AgentProfile[];
  isPluginEnabledForAgent?: (agentId: string, pluginId: string) => boolean;
  onTogglePluginForAgent?: (agentId: string, pluginId: string, enable: boolean) => Promise<void>;
}

export const PluginDetailsDrawer: React.FC<PluginDetailsDrawerProps> = ({
  plugin,
  isOpen,
  onClose,
  presentation = 'modal',
  onToggleStatus,
  onSaveConfig,
  onAction,
  connection,
  agents = [],
  isPluginEnabledForAgent,
  onTogglePluginForAgent,
}) => {
  const { t } = useMessages(routinesPluginsNotificationsMessages);
  useProviderRegistry();
  const mcpEngines = getMcpHostEngineKeys();
  const [activeTab, setActiveTab] = useState<'config' | 'providers' | 'agents'>('config');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [readOnly, setReadOnly] = useState(true);
  const [account, setAccount] = useState('');
  const [customPort, setCustomPort] = useState(8080);
  const [enabledProviders, setEnabledProviders] = useState<string[]>(() => getMcpHostEngineKeys());
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!plugin || !isOpen) return;

    let isMounted = true;
    const initialConfig = (plugin as ActivePlugin).config;
    setApiKey(initialConfig?.apiKey || '');
    setReadOnly(initialConfig?.readOnly ?? true);
    setAccount(initialConfig?.account || '');
    setCustomPort(initialConfig?.customPort || 8080);
    if (Array.isArray(initialConfig?.enabledProviders) && initialConfig.enabledProviders.length > 0) {
      setEnabledProviders(initialConfig.enabledProviders);
    } else {
      setEnabledProviders(getMcpHostEngineKeys());
    }
    setShowKey(false);
    setSavedSuccess(false);
    setValidationError(null);

    // Fetch persistent config from backend
    invokeCommand<PluginConfig | null>('get_plugin_config', { pluginId: plugin.id })
      .then((cfg) => {
        if (!isMounted || !cfg) return;
        if (cfg.apiKey !== undefined) setApiKey(cfg.apiKey || '');
        if (cfg.readOnly !== undefined) setReadOnly(cfg.readOnly);
        if (cfg.account !== undefined) setAccount(cfg.account || '');
        if (cfg.customPort !== undefined) setCustomPort(cfg.customPort || 8080);
        if (Array.isArray(cfg.enabledProviders) && cfg.enabledProviders.length > 0) {
          setEnabledProviders(cfg.enabledProviders);
        }
      })
      .catch(() => {
        // Fallback to in-memory config if IPC unavailable
      });

    return () => {
      isMounted = false;
    };
  }, [plugin, isOpen]);

  if (!isOpen || !plugin) return null;

  const isInstalled = connection
    ? connection.state === 'connected'
    : (plugin as ActivePlugin).status === 'installed';

  const handleConnect = async () => {
    setValidationError(null);

    if (plugin.authentication === 'apiKey' && !apiKey.trim()) {
      setValidationError(t('pluginDetailsErrorApiKeyRequired'));
      setActiveTab('config');
      return;
    }

    if (plugin.authentication === 'localMCP' && (!customPort || customPort <= 0)) {
      setValidationError(t('pluginDetailsErrorPortRequired'));
      setActiveTab('config');
      return;
    }

    const configToSave: PluginConfig = {
      apiKey: apiKey.trim(),
      readOnly,
      account: account.trim(),
      customPort,
      enabledProviders,
    };

    try {
      await invokeCommand('save_plugin_config', {
        pluginId: plugin.id,
        config: configToSave,
      });
    } catch (err) {
      console.warn('[PluginDetailsDrawer] save_plugin_config failed on connect:', err);
    }

    onSaveConfig?.(plugin.id, configToSave);

    if (onAction) {
      onAction(plugin.id, 'connect');
    }
    if (onToggleStatus) {
      onToggleStatus(plugin);
    }
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2500);
  };

  const handleDisconnect = () => {
    if (onAction) {
      onAction(plugin.id, 'disconnect');
    }
    if (onToggleStatus) {
      onToggleStatus(plugin);
    }
  };

  const handleSaveConfigOnly = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setValidationError(null);

    const configToSave: PluginConfig = {
      apiKey: apiKey.trim(),
      readOnly,
      account: account.trim(),
      customPort,
      enabledProviders,
    };

    try {
      await invokeCommand('save_plugin_config', {
        pluginId: plugin.id,
        config: configToSave,
      });
    } catch (err) {
      console.warn('[PluginDetailsDrawer] save_plugin_config failed on connect:', err);
    }

    onSaveConfig?.(plugin.id, configToSave);
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2500);
  };

  const handleToggleProvider = async (engineKey: string) => {
    const isCurrentlyEnabled = enabledProviders.includes(engineKey);
    const nextProviders = isCurrentlyEnabled
      ? enabledProviders.filter((p) => p !== engineKey)
      : [...enabledProviders, engineKey];

    setEnabledProviders(nextProviders);

    const updatedConfig: PluginConfig = {
      apiKey: apiKey.trim(),
      readOnly,
      account: account.trim(),
      customPort,
      enabledProviders: nextProviders,
    };

    try {
      await invokeCommand('save_plugin_config', {
        pluginId: plugin.id,
        config: updatedConfig,
      });
    } catch (err) {
      console.warn('[PluginDetailsDrawer] save_plugin_config failed on provider toggle:', err);
    }

    onSaveConfig?.(plugin.id, updatedConfig);

    // Sync all workspace agents that match this engine
    const targetAgents = agents.filter((a) => a.engine === engineKey);
    if (targetAgents.length > 0 && onTogglePluginForAgent) {
      const shouldEnable = !isCurrentlyEnabled;
      await Promise.allSettled(
        targetAgents.map((agent) =>
          onTogglePluginForAgent(agent.id, plugin.id, shouldEnable)
        )
      );
    }
  };

  const handleToggleAgent = async (agentId: string) => {
    if (!onTogglePluginForAgent) return;
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) return;

    const isEnabled = isPluginEnabledForAgent
      ? isPluginEnabledForAgent(agent.id, plugin.id)
      : !agent.disabledPluginIds?.includes(plugin.id);

    await onTogglePluginForAgent(agent.id, plugin.id, !isEnabled);
  };

  const headerDescription = (
    <div className="plugin-details__header-meta">
      <div className="plugin-details__header-badges">
        <span
          className={`plugin-card__tile plugin-details__tile${plugin.prefersDarkTile ? ' plugin-card__tile--ink' : ''}`}
        >
          <BrandLogo alt={plugin.name} size={16} variant={plugin.logo} fallbackIcon={plugin.fallbackIcon} />
        </span>
        <span className="installed-drawer__chip installed-drawer__chip--mono">
          {plugin.version}
        </span>
        <span className="plugin-details__category-chip">
          {(() => {
            const catMap: Record<PluginCategory, keyof typeof routinesPluginsNotificationsMessages.en> = {
              developer: 'pluginCategoryBadgeDeveloper',
              productivity: 'pluginCategoryBadgeProductivity',
              creative: 'pluginCategoryBadgeCreative',
              marketing: 'pluginCategoryBadgeMarketing',
              finance: 'pluginCategoryBadgeFinance',
            };
            return t(catMap[plugin.category] ?? 'pluginCategoryBadgeDeveloper');
          })()}
        </span>
        <span className="plugin-details__vendor-meta">
          {t('pluginDetailsMetaBy', { vendor: plugin.vendor, auth: plugin.authentication })}
        </span>
      </div>

      {/* Connection Status Pill */}
      <span
        className={`installed-drawer__status-pill${isInstalled ? ' installed-drawer__status-pill--active' : ''}`}
      >
        <i aria-hidden="true" className="installed-drawer__status-dot" />
        {isInstalled ? t('pluginDetailsStatusConnected') : t('pluginDetailsStatusDisconnected')}
      </span>
    </div>
  );

  const detailsBody = (
    <div className="plugin-details__body">
      {presentation === 'inline' ? (
        <div className="installed-drawer__inline-bar">{headerDescription}</div>
      ) : null}

      {/* Segmented Tab Navigation */}
      <div className="segmented-control plugin-details__tabs">
        <button
          type="button"
          className={`segmented-control__button plugin-details__tab${activeTab === 'config' ? ' segmented-control__button--selected' : ''}`}
          onClick={() => setActiveTab('config')}
        >
          {t('pluginDetailsTabConfig')}
        </button>
        <button
          type="button"
          className={`segmented-control__button plugin-details__tab${activeTab === 'providers' ? ' segmented-control__button--selected' : ''}`}
          onClick={() => setActiveTab('providers')}
        >
          {t('pluginDetailsTabProviders', { count: mcpEngines.length })}
        </button>
        <button
          type="button"
          className={`segmented-control__button plugin-details__tab${activeTab === 'agents' ? ' segmented-control__button--selected' : ''}`}
          onClick={() => setActiveTab('agents')}
        >
          {t('pluginDetailsTabAgents', { count: agents.length })}
        </button>
      </div>

      {/* Validation Error Banner */}
      {validationError && (
        <div role="alert" className="installed-drawer__error">
          <span>{validationError}</span>
        </div>
      )}

      {/* Success Banner */}
      {savedSuccess && (
        <div className="plugin-details__success">
          <CheckIcon size={14} />
          <span>{t('pluginDetailsSavedSuccess')}</span>
        </div>
      )}

      {/* TAB 1: CONFIGURATION & CREDENTIALS */}
      {activeTab === 'config' && (
        <div className="plugin-details__config-grid">
          <div className="plugin-details__col">
            {/* Overview */}
            <div className="installed-drawer__section">
              <label className="installed-drawer__section-title">
                {t('pluginDetailsDescLabel')}
              </label>
              <p className="installed-drawer__description">
                {plugin.description}
              </p>
            </div>

            {/* Permissions / Capabilities */}
            <div className="installed-drawer__section">
              <label className="installed-drawer__section-title plugin-details__label-icon">
                <ShieldIcon size={13} className="plugin-details__accent-icon" />
                <span>{t('pluginDetailsCapabilitiesLabel')}</span>
              </label>
              <div className="plugin-details__perm-list">
                {plugin.permissions.map((perm, idx) => (
                  <div key={idx} className="plugin-details__perm-item">
                    <CheckIcon size={13} className="plugin-details__ok-icon" />
                    <span>{perm}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="plugin-details__col">
            {/* Credentials Configuration */}
            <div className="installed-drawer__config-card">
              <label className="installed-drawer__section-title plugin-details__label-icon">
                <KeyIcon size={13} className="plugin-details__accent-icon" />
                <span>{t('pluginDetailsCredentialsLabel')}</span>
              </label>

              {/* API Key field */}
              {plugin.authentication === 'apiKey' && (
                <div className="installed-drawer__config-field">
                  <label className="install-plugin-modal__label">
                    {t('pluginDetailsApiKeyLabel')}
                  </label>
                  <div className="installed-drawer__config-input-row">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        if (validationError) setValidationError(null);
                      }}
                      placeholder={t('pluginDetailsApiKeyPlaceholder', { name: plugin.name })}
                      className={`install-plugin-modal__input${showKey ? ' plugin-details__input--mono' : ''}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey(!showKey)}
                      className="secondary-button install-plugin-modal__browse-btn"
                    >
                      {showKey ? t('pluginDetailsHideKey') : t('pluginDetailsShowKey')}
                    </button>
                  </div>
                </div>
              )}

              {/* Local IPC Port */}
              {plugin.authentication === 'localMCP' && (
                <div className="installed-drawer__config-field">
                  <label className="install-plugin-modal__label">
                    {t('pluginDetailsLocalPortLabel')}
                  </label>
                  <input
                    type="number"
                    value={customPort}
                    onChange={(e) => {
                      setCustomPort(Number(e.target.value));
                      if (validationError) setValidationError(null);
                    }}
                    className="install-plugin-modal__input plugin-details__port-input"
                  />
                </div>
              )}

              {/* Connected Account */}
              {plugin.authentication.startsWith('oauth') && (
                <div className="installed-drawer__config-field">
                  <label className="install-plugin-modal__label">
                    {t('pluginDetailsAccountLabel')}
                  </label>
                  <input
                    type="text"
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    placeholder={t('pluginDetailsAccountPlaceholder')}
                    className="install-plugin-modal__input"
                  />
                </div>
              )}

              {/* Read-Only Mode Toggle */}
              <div className="plugin-details__readonly-row">
                <div className="plugin-details__readonly-copy">
                  <div className="plugin-details__readonly-title">
                    <LockIcon size={13} />
                    <span>{t('pluginDetailsReadOnlyTitle')}</span>
                  </div>
                  <div className="installed-drawer__config-desc">
                    {t('pluginDetailsReadOnlyDesc')}
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={readOnly}
                  onClick={() => setReadOnly(!readOnly)}
                  className="ui-switch"
                >
                  <span className="ui-switch__knob" />
                </button>
              </div>

              <div className="plugin-details__actions-row">
                <button
                  type="button"
                  onClick={handleSaveConfigOnly}
                  className="secondary-button installed-drawer__config-save-btn"
                >
                  {t('pluginDetailsSaveSettingsBtn')}
                </button>

                {plugin.docUrl && (
                  <a
                    href={plugin.docUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="installed-drawer__link plugin-details__docs-link"
                  >
                    <span>{t('pluginDetailsProviderDocs')}</span>
                    <ExternalLinkIcon size={12} />
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SELECTION BY AI ENGINES / PROVIDERS */}
      {activeTab === 'providers' && (
        <div className="installed-drawer__section">
          <p className="installed-drawer__description">
            {t('pluginDetailsProvidersIntro')}
          </p>

          <div className="plugin-details__entity-grid">
            {mcpEngines.map((engineKey) => {
              const name = getEngineDisplayName(engineKey);
              const vendor = getEngineVendor(engineKey) || '';
              const engineAgents = agents.filter((a) => a.engine === engineKey);
              const isEnabled = enabledProviders.includes(engineKey);

              return (
                <div key={engineKey} className="installed-drawer__agent-row">
                  <div className="installed-drawer__agent-info">
                    <EngineBrandLogo engine={engineKey} size={24} label={name} />
                    <div>
                      <div className="plugin-details__entity-head">
                        <strong className="installed-drawer__agent-name">{name}</strong>
                        <span className="installed-drawer__chip">
                          {engineAgents.length === 0
                            ? t('pluginDetailsEngineAgentZero')
                            : engineAgents.length === 1
                              ? t('pluginDetailsEngineAgentOne', { count: engineAgents.length })
                              : t('pluginDetailsEngineAgentMany', { count: engineAgents.length })}
                        </span>
                      </div>
                      <span className="installed-drawer__agent-engine">
                        {vendor ? `${vendor} · ` : ''}Model Context Protocol
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-label={t('pluginDetailsEnableForEngineAria', {
                      plugin: plugin.name,
                      engine: name,
                    })}
                    aria-checked={isEnabled}
                    onClick={() => handleToggleProvider(engineKey)}
                    className="ui-switch"
                  >
                    <span className="ui-switch__knob" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: SELECTION BY WORKSPACE AGENTS */}
      {activeTab === 'agents' && (
        <div className="installed-drawer__section">
          <p className="installed-drawer__description">
            {t('pluginDetailsAgentsIntro')}
          </p>

          {agents.length === 0 ? (
            <div className="plugin-details__empty-box">
              {t('pluginDetailsAgentsEmpty')}
            </div>
          ) : (
            <div className="plugin-details__entity-grid">
              {agents.map((agent) => {
                const isEnabled = isPluginEnabledForAgent
                  ? isPluginEnabledForAgent(agent.id, plugin.id)
                  : !agent.disabledPluginIds?.includes(plugin.id);
                const engineName = getEngineDisplayName(agent.engine);

                return (
                  <div key={agent.id} className="installed-drawer__agent-row">
                    <div className="installed-drawer__agent-info">
                      <AgentAvatar id={agent.id} name={agent.name} avatar={agent.avatar} size={32} />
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
                        plugin: plugin.name,
                        agent: agent.name,
                      })}
                      aria-checked={isEnabled}
                      onClick={() => handleToggleAgent(agent.id)}
                      className="ui-switch"
                    >
                      <span className="ui-switch__knob" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {presentation === 'inline' ? (
        <footer className="installed-drawer__footer-zone plugin-details__inline-footer">
          <button
            type="button"
            className="secondary-button install-plugin-modal__footer-btn"
            onClick={onClose}
          >
            {t('commonBack')}
          </button>
          {isInstalled ? (
            <button
              type="button"
              className="primary-button danger-button install-plugin-modal__footer-btn"
              onClick={handleDisconnect}
            >
              {t('pluginDetailsBtnDisconnect')}
            </button>
          ) : (
            <button
              type="button"
              className="primary-button install-plugin-modal__footer-btn"
              onClick={() => void handleConnect()}
            >
              {t('pluginDetailsBtnConnectService')}
            </button>
          )}
        </footer>
      ) : null}
    </div>
  );

  if (presentation === 'inline') {
    return (
      <SettingsInlineSubview
        title={plugin.name}
        subtitle={plugin.summary}
        parentLabel={t('pluginsTitle')}
        testId="plugin-details-inline-view"
      >
        {detailsBody}
      </SettingsInlineSubview>
    );
  }

  return (
    <Sheet
      open={isOpen}
      onCancel={onClose}
      size="wide"
      title={plugin.name}
      description={headerDescription}
      secondary={{
        label: t('commonClose'),
        onClick: onClose,
      }}
      primary={
        isInstalled
          ? {
              label: t('pluginDetailsBtnDisconnect'),
              variant: 'danger',
              onClick: handleDisconnect,
            }
          : {
              label: t('pluginDetailsBtnConnectService'),
              variant: 'primary',
              onClick: handleConnect,
            }
      }
    >
      {detailsBody}
    </Sheet>
  );
};

export default PluginDetailsDrawer;
