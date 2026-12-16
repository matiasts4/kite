import React, { useEffect, useMemo, useState } from 'react';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import {
  installCustomMcpServer,
  testPluginMcpServer,
  type CustomMcpInstallSpec,
  type PluginMcpTestResultDto,
  type PluginRecordDto,
} from '../../../lib/ipc/pluginRuntime';
import { Modal } from '../../ui/Modal';
import { Tabs, type TabItem } from '../../ui/Tabs';
import { PLUGINS_UPDATED_EVENT } from './useInstalledPlugins';

export type CustomMcpTab = 'stdio' | 'http' | 'json';

export interface AddCustomMcpModalProps {
  open: boolean;
  onClose: () => void;
  workspaceId?: string | null;
  onInstalled?: (plugin: PluginRecordDto) => Promise<void> | void;
}

interface KeyValueRow {
  id: number;
  key: string;
  value: string;
}

/** Splits shell-style argument string supporting single and double quoted tokens. */
export function parseShellArgs(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  const trimmed = raw.trim();
  if (!trimmed) return args;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}

function rowsToRecord(rows: readonly KeyValueRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    out[k] = row.value;
  }
  return out;
}

function formatCustomMcpError(err: unknown, locale?: AppLocale): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return translate(routinesPluginsNotificationsMessages, 'installErrorFallback', undefined, locale);
}

const SAMPLE_MCP_JSON = `{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-memory"]
    }
  }
}`;

export const AddCustomMcpModal: React.FC<AddCustomMcpModalProps> = ({
  open,
  onClose,
  workspaceId,
  onInstalled,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const [activeTab, setActiveTab] = useState<CustomMcpTab>('stdio');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [command, setCommand] = useState('npx');
  const [argsText, setArgsText] = useState('');
  const [envRows, setEnvRows] = useState<KeyValueRow[]>([]);
  const [httpUrl, setHttpUrl] = useState('');
  const [headerRows, setHeaderRows] = useState<KeyValueRow[]>([]);
  const [rawJson, setRawJson] = useState('');
  const [, setNextRowId] = useState(1);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installedPlugin, setInstalledPlugin] = useState<PluginRecordDto | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, PluginMcpTestResultDto>>({});

  const tabItems = useMemo<TabItem[]>(
    () => [
      { id: 'stdio', label: t('customMcpTabStdio') },
      { id: 'http', label: t('customMcpTabHttp') },
      { id: 'json', label: t('customMcpTabJson') },
    ],
    [t],
  );

  useEffect(() => {
    if (!open) {
      setActiveTab('stdio');
      setName('');
      setDescription('');
      setCommand('npx');
      setArgsText('');
      setEnvRows([]);
      setHttpUrl('');
      setHeaderRows([]);
      setRawJson('');
      setSubmitting(false);
      setError(null);
      setInstalledPlugin(null);
      setTestingId(null);
      setTestResults({});
    }
  }, [open]);

  const addKvRow = (setter: React.Dispatch<React.SetStateAction<KeyValueRow[]>>) => {
    setNextRowId((id) => {
      setter((prev) => [...prev, { id, key: '', value: '' }]);
      return id + 1;
    });
  };

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (submitting) return;
    setError(null);

    let spec: CustomMcpInstallSpec;
    if (activeTab === 'json') {
      if (!rawJson.trim()) {
        setError(t('customMcpErrorJsonRequired'));
        return;
      }
      spec = {
        name: name.trim() || undefined,
        displayName: name.trim() || undefined,
        description: description.trim() || undefined,
        transport: 'json',
        rawJson: rawJson.trim(),
      };
    } else if (activeTab === 'http') {
      if (!name.trim()) {
        setError(t('customMcpErrorNameRequired'));
        return;
      }
      const trimmedUrl = httpUrl.trim();
      if (!/^https?:\/\/\S+/i.test(trimmedUrl)) {
        setError(t('customMcpErrorUrlRequired'));
        return;
      }
      spec = {
        name: name.trim(),
        displayName: name.trim(),
        description: description.trim() || undefined,
        transport: 'http',
        url: trimmedUrl,
        headers: rowsToRecord(headerRows),
      };
    } else {
      if (!name.trim()) {
        setError(t('customMcpErrorNameRequired'));
        return;
      }
      if (!command.trim()) {
        setError(t('customMcpErrorCommandRequired'));
        return;
      }
      spec = {
        name: name.trim(),
        displayName: name.trim(),
        description: description.trim() || undefined,
        transport: 'stdio',
        command: command.trim(),
        args: parseShellArgs(argsText),
        env: rowsToRecord(envRows),
      };
    }

    setSubmitting(true);
    try {
      const installed = await installCustomMcpServer(spec, workspaceId);
      setInstalledPlugin(installed);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(PLUGINS_UPDATED_EVENT));
      }
      await onInstalled?.(installed);
    } catch (err) {
      setError(formatCustomMcpError(err, locale));
    } finally {
      setSubmitting(false);
    }
  };

  const handleTest = async (serverId: string) => {
    if (testingId) return;
    setTestingId(serverId);
    try {
      const result = await testPluginMcpServer(serverId, workspaceId);
      setTestResults((prev) => ({ ...prev, [serverId]: result }));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(PLUGINS_UPDATED_EVENT));
      }
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [serverId]: {
          serverId,
          ok: false,
          transport: activeTab,
          toolCount: 0,
          toolNames: [],
          latencyMs: 0,
          error: formatCustomMcpError(err, locale),
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const footer = installedPlugin ? (
    <button
      type="button"
      className="primary-button install-plugin-modal__footer-btn"
      onClick={onClose}
    >
      {t('setupModalDoneBtn')}
    </button>
  ) : (
    <>
      <button
        type="button"
        className="secondary-button install-plugin-modal__footer-btn"
        disabled={submitting}
        onClick={onClose}
      >
        {t('commonCancel')}
      </button>
      <button
        type="button"
        className="primary-button install-plugin-modal__footer-btn"
        disabled={submitting}
        aria-busy={submitting}
        data-testid="custom-mcp-submit-btn"
        onClick={() => void handleSubmit()}
      >
        {submitting ? t('customMcpSubmittingBtn') : t('customMcpSubmitBtn')}
      </button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={t('customMcpModalTitle')}
      description={t('customMcpModalDesc')}
      closeLabel={t('customMcpModalCloseLabel')}
      size="md"
      footer={footer}
    >
      {installedPlugin ? (
        <div className="plugin-setup-modal" data-testid="custom-mcp-success-view">
          <p className="plugin-setup-modal__saved">
            {t('customMcpAddedSuccess', {
              name: installedPlugin.displayName || installedPlugin.name,
            })}
          </p>
          {installedPlugin.mcpServers.length > 0 ? (
            <section className="plugin-setup-modal__test-section">
              <h4 className="plugin-setup-modal__section-title">{t('setupModalTestHeading')}</h4>
              <ul className="plugin-setup-modal__mcp-list">
                {installedPlugin.mcpServers.map((srv) => {
                  const probe = testResults[srv.id];
                  const isTesting = testingId === srv.id;
                  return (
                    <li key={srv.id} className="plugin-setup-modal__mcp-row">
                      <div className="plugin-setup-modal__mcp-head">
                        <span className="plugin-setup-modal__mcp-name">{srv.serverName}</span>
                        <span className="plugin-catalog__kind-pill">{srv.transport}</span>
                        <button
                          type="button"
                          className="secondary-button plugin-catalog__action-btn"
                          disabled={isTesting}
                          data-testid={`custom-mcp-test-${srv.id}`}
                          onClick={() => void handleTest(srv.id)}
                        >
                          {isTesting
                            ? t('installedDrawerMcpTestingBtn')
                            : t('installedDrawerMcpTestBtn')}
                        </button>
                      </div>
                      {probe ? (
                        <div
                          className={`plugin-setup-modal__probe-result ${
                            probe.ok
                              ? 'plugin-setup-modal__probe-result--ok'
                              : 'plugin-setup-modal__probe-result--err'
                          }`}
                        >
                          <span>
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
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      ) : (
        <div className="install-plugin-modal" data-testid="add-custom-mcp-modal">
          <Tabs
            items={tabItems}
            value={activeTab}
            onChange={(id) => {
              setActiveTab(id as CustomMcpTab);
              setError(null);
            }}
            ariaLabel={t('customMcpModalTitle')}
            size="sm"
          />

          {error ? (
            <div role="alert" className="install-plugin-modal__error">
              <span>{error}</span>
            </div>
          ) : null}

          <form className="install-plugin-modal__form" onSubmit={(e) => void handleSubmit(e)}>
            <div className="install-plugin-modal__two-col">
              <div className="install-plugin-modal__field">
                <label className="install-plugin-modal__label" htmlFor="custom-mcp-name">
                  {t('customMcpNameLabel')}
                </label>
                <input
                  id="custom-mcp-name"
                  type="text"
                  className="install-plugin-modal__input"
                  placeholder={t('customMcpNamePlaceholder')}
                  value={name}
                  disabled={submitting}
                  data-testid="custom-mcp-name-input"
                  onChange={(e) => {
                    setName(e.currentTarget.value);
                    if (error) setError(null);
                  }}
                />
              </div>

              <div className="install-plugin-modal__field">
                <label className="install-plugin-modal__label" htmlFor="custom-mcp-desc">
                  {t('customMcpDescLabel')}
                </label>
                <input
                  id="custom-mcp-desc"
                  type="text"
                  className="install-plugin-modal__input"
                  placeholder={t('customMcpDescPlaceholder')}
                  value={description}
                  disabled={submitting}
                  onChange={(e) => setDescription(e.currentTarget.value)}
                />
              </div>
            </div>

            {activeTab === 'stdio' ? (
              <>
                <div className="install-plugin-modal__two-col">
                  <div className="install-plugin-modal__field">
                    <label className="install-plugin-modal__label" htmlFor="custom-mcp-command">
                      {t('customMcpCommandLabel')}
                    </label>
                    <input
                      id="custom-mcp-command"
                      type="text"
                      className="install-plugin-modal__input"
                      placeholder={t('customMcpCommandPlaceholder')}
                      value={command}
                      disabled={submitting}
                      data-testid="custom-mcp-command-input"
                      onChange={(e) => {
                        setCommand(e.currentTarget.value);
                        if (error) setError(null);
                      }}
                    />
                  </div>
                  <div className="install-plugin-modal__field">
                    <label className="install-plugin-modal__label" htmlFor="custom-mcp-args">
                      {t('customMcpArgsLabel')}
                    </label>
                    <input
                      id="custom-mcp-args"
                      type="text"
                      className="install-plugin-modal__input"
                      placeholder={t('customMcpArgsPlaceholder')}
                      value={argsText}
                      disabled={submitting}
                      data-testid="custom-mcp-args-input"
                      onChange={(e) => setArgsText(e.currentTarget.value)}
                    />
                  </div>
                </div>
                <p className="install-plugin-modal__hint">{t('customMcpArgsHint')}</p>

                <div className="custom-mcp-kv">
                  <div className="custom-mcp-kv__head">
                    <span className="install-plugin-modal__label">{t('customMcpEnvLabel')}</span>
                    <button
                      type="button"
                      className="secondary-button plugin-catalog__action-btn"
                      disabled={submitting}
                      onClick={() => addKvRow(setEnvRows)}
                    >
                      + {t('customMcpAddEnvBtn')}
                    </button>
                  </div>
                  {envRows.map((row) => (
                    <div key={row.id} className="custom-mcp-kv__row">
                      <input
                        type="text"
                        className="install-plugin-modal__input"
                        placeholder={t('customMcpKeyPlaceholder')}
                        value={row.key}
                        disabled={submitting}
                        onChange={(e) => {
                          const val = e.currentTarget.value;
                          setEnvRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, key: val } : r)),
                          );
                        }}
                      />
                      <input
                        type="password"
                        className="install-plugin-modal__input"
                        placeholder={t('customMcpValuePlaceholder')}
                        value={row.value}
                        disabled={submitting}
                        onChange={(e) => {
                          const val = e.currentTarget.value;
                          setEnvRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, value: val } : r)),
                          );
                        }}
                      />
                      <button
                        type="button"
                        className="plugin-catalog__remove-btn"
                        disabled={submitting}
                        onClick={() => setEnvRows((prev) => prev.filter((r) => r.id !== row.id))}
                      >
                        {t('commonRemove')}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : null}

            {activeTab === 'http' ? (
              <>
                <div className="install-plugin-modal__field">
                  <label className="install-plugin-modal__label" htmlFor="custom-mcp-url">
                    {t('customMcpUrlLabel')}
                  </label>
                  <input
                    id="custom-mcp-url"
                    type="url"
                    className="install-plugin-modal__input"
                    placeholder={t('customMcpUrlPlaceholder')}
                    value={httpUrl}
                    disabled={submitting}
                    data-testid="custom-mcp-url-input"
                    onChange={(e) => {
                      setHttpUrl(e.currentTarget.value);
                      if (error) setError(null);
                    }}
                  />
                </div>

                <div className="custom-mcp-kv">
                  <div className="custom-mcp-kv__head">
                    <span className="install-plugin-modal__label">{t('customMcpHeadersLabel')}</span>
                    <button
                      type="button"
                      className="secondary-button plugin-catalog__action-btn"
                      disabled={submitting}
                      onClick={() => addKvRow(setHeaderRows)}
                    >
                      + {t('customMcpAddHeaderBtn')}
                    </button>
                  </div>
                  {headerRows.map((row) => (
                    <div key={row.id} className="custom-mcp-kv__row">
                      <input
                        type="text"
                        className="install-plugin-modal__input"
                        placeholder="Authorization"
                        value={row.key}
                        disabled={submitting}
                        onChange={(e) => {
                          const val = e.currentTarget.value;
                          setHeaderRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, key: val } : r)),
                          );
                        }}
                      />
                      <input
                        type="password"
                        className="install-plugin-modal__input"
                        placeholder="Bearer ..."
                        value={row.value}
                        disabled={submitting}
                        onChange={(e) => {
                          const val = e.currentTarget.value;
                          setHeaderRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, value: val } : r)),
                          );
                        }}
                      />
                      <button
                        type="button"
                        className="plugin-catalog__remove-btn"
                        disabled={submitting}
                        onClick={() =>
                          setHeaderRows((prev) => prev.filter((r) => r.id !== row.id))
                        }
                      >
                        {t('commonRemove')}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : null}

            {activeTab === 'json' ? (
              <div className="install-plugin-modal__field">
                <label className="install-plugin-modal__label" htmlFor="custom-mcp-json">
                  {t('customMcpJsonLabel')}
                </label>
                <textarea
                  id="custom-mcp-json"
                  className="custom-mcp-json__textarea"
                  rows={8}
                  placeholder={SAMPLE_MCP_JSON}
                  value={rawJson}
                  disabled={submitting}
                  data-testid="custom-mcp-json-input"
                  onChange={(e) => {
                    setRawJson(e.currentTarget.value);
                    if (error) setError(null);
                  }}
                />
                <p className="install-plugin-modal__hint">{t('customMcpJsonHint')}</p>
              </div>
            ) : null}
          </form>
        </div>
      )}
    </Modal>
  );
};

export default AddCustomMcpModal;
