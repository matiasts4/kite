import React, { useEffect, useMemo, useState } from 'react';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import {
  getPluginConfig,
  savePluginConfig,
  testPluginMcpServer,
  type PluginConfigFieldStatusDto,
  type PluginMcpTestResultDto,
  type PluginRecordDto,
} from '../../../lib/ipc/pluginRuntime';
import { Modal } from '../../ui/Modal';
import { ExternalLinkIcon, PuzzleIcon } from './pluginIcons';
import { PLUGINS_UPDATED_EVENT } from './useInstalledPlugins';

export interface PluginSetupModalProps {
  plugin: PluginRecordDto | null;
  open: boolean;
  onClose: () => void;
  workspaceId?: string | null;
  onConfigured?: (updatedPlugin?: PluginRecordDto) => Promise<void> | void;
}

function safeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function formatError(err: unknown, locale?: AppLocale): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return translate(routinesPluginsNotificationsMessages, 'installedDrawerActionError', undefined, locale);
}

function dispatchPluginsUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PLUGINS_UPDATED_EVENT));
  }
}

export const PluginSetupModal: React.FC<PluginSetupModalProps> = ({
  plugin,
  open,
  onClose,
  workspaceId,
  onConfigured,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const [fields, setFields] = useState<PluginConfigFieldStatusDto[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, PluginMcpTestResultDto>>({});
  const [logoFailed, setLogoFailed] = useState(false);
  const [livePlugin, setLivePlugin] = useState<PluginRecordDto | null>(plugin);

  useEffect(() => {
    setLivePlugin(plugin);
  }, [plugin]);

  useEffect(() => {
    if (!open || !plugin) {
      setFields([]);
      setDrafts({});
      setLoading(false);
      setSaving(false);
      setSavedNotice(false);
      setError(null);
      setTestingId(null);
      setTestResults({});
      setLogoFailed(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setSavedNotice(false);
    setTestResults({});
    getPluginConfig(plugin.dirId, workspaceId)
      .then((loaded) => {
        if (cancelled) return;
        setFields(loaded);
        const initial: Record<string, string> = {};
        for (const f of loaded) {
          initial[f.key] = f.secret ? '' : (f.value ?? f.defaultValue ?? '');
        }
        setDrafts(initial);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[PluginSetupModal] Failed loading config fields:', err);
        setError(formatError(err, locale));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, plugin?.dirId, workspaceId, locale]);

  const activePlugin = livePlugin ?? plugin;

  const effectiveFields = useMemo<PluginConfigFieldStatusDto[]>(() => {
    if (fields.length > 0) return fields;
    if (!activePlugin?.configSchema) return [];
    const missingSet = new Set(activePlugin.missingRequiredConfig ?? []);
    return activePlugin.configSchema.map((schema) => ({
      key: schema.key,
      label: schema.label,
      description: schema.description ?? null,
      placeholder: schema.placeholder ?? null,
      secret: Boolean(schema.secret),
      required: Boolean(schema.required),
      defaultValue: schema.defaultValue ?? null,
      isSet: !missingSet.has(schema.key) && Boolean(schema.defaultValue),
      value: schema.secret ? null : (schema.defaultValue ?? null),
    }));
  }, [fields, activePlugin]);

  const remainingMissingCount = useMemo(
    () => effectiveFields.filter((f) => f.required && !f.isSet).length,
    [effectiveFields],
  );

  if (!open || !activePlugin) return null;

  const title = activePlugin.displayName || activePlugin.name;
  const docsHref = safeHttpUrl(activePlugin.homepage) ?? safeHttpUrl(activePlugin.repository);

  const handleSave = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const updates: Record<string, string> = {};
      for (const field of effectiveFields) {
        const val = drafts[field.key] ?? '';
        if (field.secret) {
          if (val.trim().length > 0) {
            updates[field.key] = val.trim();
          }
        } else {
          updates[field.key] = val.trim();
        }
      }
      const res = await savePluginConfig(activePlugin.dirId, updates, undefined, workspaceId);
      setFields(res.fields);
      const nextDrafts: Record<string, string> = {};
      for (const f of res.fields) {
        nextDrafts[f.key] = f.secret ? '' : (f.value ?? f.defaultValue ?? '');
      }
      setDrafts(nextDrafts);
      setSavedNotice(true);
      const updated = res.plugins?.find((p) => p.dirId === activePlugin.dirId);
      if (updated) {
        setLivePlugin(updated);
      }
      dispatchPluginsUpdated();
      await onConfigured?.(updated);
    } catch (err) {
      console.warn('[PluginSetupModal] Failed saving plugin config:', err);
      setError(formatError(err, locale));
    } finally {
      setSaving(false);
    }
  };

  const handleTestServer = async (serverId: string) => {
    if (testingId) return;
    setTestingId(serverId);
    setError(null);
    try {
      const result = await testPluginMcpServer(serverId, workspaceId);
      setTestResults((prev) => ({ ...prev, [serverId]: result }));
      dispatchPluginsUpdated();
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [serverId]: {
          serverId,
          ok: false,
          transport: 'unknown',
          toolCount: 0,
          toolNames: [],
          latencyMs: 0,
          error: formatError(err, locale),
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const footer = (
    <>
      <button
        type="button"
        className="secondary-button install-plugin-modal__footer-btn"
        disabled={saving}
        onClick={onClose}
      >
        {remainingMissingCount > 0 ? t('setupModalSkipBtn') : t('setupModalDoneBtn')}
      </button>
      {effectiveFields.length > 0 ? (
        <button
          type="button"
          className="primary-button install-plugin-modal__footer-btn"
          disabled={saving}
          aria-busy={saving}
          data-testid="plugin-setup-save-btn"
          onClick={() => void handleSave()}
        >
          {saving ? t('installedDrawerConfigSaving') : t('installedDrawerConfigSave')}
        </button>
      ) : null}
    </>
  );

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={t('setupModalTitle', { name: title })}
      description={t('setupModalDesc')}
      closeLabel={t('setupModalCloseLabel')}
      size="md"
      footer={footer}
    >
      <div className="plugin-setup-modal" data-testid="plugin-setup-modal">
        <div className="plugin-setup-modal__header">
          <span aria-hidden="true" className="plugin-catalog__tile">
            {activePlugin.logoDataUri && !logoFailed ? (
              <img
                alt=""
                className="plugin-catalog__logo"
                src={activePlugin.logoDataUri}
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <PuzzleIcon size={18} />
            )}
          </span>
          <div className="plugin-setup-modal__identity">
            <strong>{title}</strong>
            <p>{activePlugin.description}</p>
          </div>
          {docsHref ? (
            <a
              className="plugin-catalog__link"
              href={docsHref}
              target="_blank"
              rel="noreferrer noopener"
            >
              <ExternalLinkIcon size={12} />
              <span>{t('setupModalDocsLink')}</span>
            </a>
          ) : null}
        </div>

        {error ? (
          <div role="alert" className="install-plugin-modal__error">
            <span>{error}</span>
          </div>
        ) : null}

        {loading ? (
          <p className="plugin-setup-modal__hint">{t('installedDrawerConfigLoading')}</p>
        ) : effectiveFields.length > 0 ? (
          <form className="plugin-setup-modal__form" onSubmit={(e) => void handleSave(e)}>
            {effectiveFields.map((field) => {
              const inputId = `setup-cfg-${activePlugin.dirId}-${field.key}`;
              const placeholder =
                field.secret && field.isSet
                  ? t('installedDrawerConfigKeepSecretPlaceholder')
                  : field.placeholder ?? '';
              return (
                <div key={field.key} className="plugin-setup-modal__field">
                  <div className="plugin-setup-modal__field-head">
                    <label htmlFor={inputId} className="install-plugin-modal__label">
                      {field.label}
                    </label>
                    <div className="plugin-setup-modal__badges">
                      {field.required ? (
                        <span className="plugin-catalog__kind-pill">
                          {t('installedDrawerConfigRequired')}
                        </span>
                      ) : null}
                      {field.isSet ? (
                        <span className="plugin-catalog__status-pill plugin-catalog__status-pill--installed">
                          {t('installedDrawerConfigSet')}
                        </span>
                      ) : field.required ? (
                        <span className="plugin-catalog__status-pill plugin-catalog__status-pill--update">
                          {t('installedDrawerConfigMissing')}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {field.description ? (
                    <p className="plugin-setup-modal__hint">{field.description}</p>
                  ) : null}
                  <input
                    id={inputId}
                    type={field.secret ? 'password' : 'text'}
                    className="install-plugin-modal__input"
                    value={drafts[field.key] ?? ''}
                    placeholder={placeholder}
                    autoComplete="off"
                    disabled={saving}
                    data-testid={`plugin-setup-input-${field.key}`}
                    onChange={(e) => {
                      setSavedNotice(false);
                      setDrafts((prev) => ({ ...prev, [field.key]: e.target.value }));
                    }}
                  />
                </div>
              );
            })}
            {savedNotice ? (
              <p className="plugin-setup-modal__saved" data-testid="plugin-setup-saved-notice">
                {t('installedDrawerConfigSaved')}
              </p>
            ) : null}
          </form>
        ) : null}

        {activePlugin.mcpServers.length > 0 ? (
          <section className="plugin-setup-modal__test-section">
            <h4 className="plugin-setup-modal__section-title">{t('setupModalTestHeading')}</h4>
            {remainingMissingCount > 0 ? (
              <p className="plugin-setup-modal__hint">{t('setupModalTestReadyHint')}</p>
            ) : null}
            <ul className="plugin-setup-modal__mcp-list">
              {activePlugin.mcpServers.map((srv) => {
                const result = testResults[srv.id];
                const isTesting = testingId === srv.id;
                const disabled = remainingMissingCount > 0 || isTesting || saving;
                return (
                  <li key={srv.id} className="plugin-setup-modal__mcp-row">
                    <div className="plugin-setup-modal__mcp-head">
                      <span className="plugin-setup-modal__mcp-name">{srv.serverName}</span>
                      <span className="plugin-catalog__kind-pill">{srv.transport}</span>
                      <button
                        type="button"
                        className="secondary-button plugin-catalog__action-btn"
                        disabled={disabled}
                        data-testid={`plugin-setup-test-${srv.id}`}
                        onClick={() => void handleTestServer(srv.id)}
                      >
                        {isTesting ? t('installedDrawerMcpTestingBtn') : t('installedDrawerMcpTestBtn')}
                      </button>
                    </div>
                    {result ? (
                      <div
                        className={`plugin-setup-modal__probe-result ${
                          result.ok
                            ? 'plugin-setup-modal__probe-result--ok'
                            : 'plugin-setup-modal__probe-result--err'
                        }`}
                        data-testid={`plugin-setup-test-result-${srv.id}`}
                      >
                        <span>
                          {result.ok
                            ? t('installedDrawerMcpTestConnected', {
                                tools: result.toolCount ?? 0,
                                ms: result.latencyMs,
                              })
                            : t('installedDrawerMcpTestFailed', {
                                ms: result.latencyMs,
                                error:
                                  result.error ??
                                  result.message ??
                                  t('installedDrawerActionError'),
                              })}
                        </span>
                        {result.ok && result.toolNames && result.toolNames.length > 0 ? (
                          <small>
                            {t('setupModalToolsPreview', {
                              tools: result.toolNames.slice(0, 6).join(', '),
                            })}
                          </small>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>
    </Modal>
  );
};

export default PluginSetupModal;
