import React, { useState } from 'react';
import { Sheet } from '../../ui/Sheet';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { TicketConnection, TicketSnapshot, formatMcpToml } from './types';
import { translate, useMessages } from '../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../lib/i18n/messages/ticketsPromptsWorkspaces';

export interface ConnectMcpModalProps {
  snapshot?: TicketSnapshot | null;
  connections: TicketConnection[];
  busy?: boolean;
  onConnect: (name: string, readOnly: boolean) => Promise<string>;
  onGetConfiguration: (id: string) => Promise<string>;
  onRevoke: (id: string) => Promise<void>;
  onClose: () => void;
}

export const ConnectMcpModal: React.FC<ConnectMcpModalProps> = ({
  connections,
  busy = false,
  onConnect,
  onGetConfiguration,
  onRevoke,
  onClose,
}) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [name, setName] = useState(() =>
    translate(ticketsPromptsWorkspacesMessages, 'ticketsMcpDefaultName')
  );
  const [readOnly, setReadOnly] = useState(false);
  const [rawConfig, setRawConfig] = useState('');
  const [copied, setCopied] = useState(false);
  const [format, setFormat] = useState<'json' | 'codex'>('json');

  const displayConfig = format === 'codex' && rawConfig ? formatMcpToml(rawConfig) : rawConfig;

  const handleCreateConnection = async () => {
    if (busy || !name.trim()) return;
    setRawConfig('');
    setCopied(false);
    const cfg = await onConnect(name.trim(), readOnly);
    setRawConfig(cfg);
  };

  const handleShowConfig = async (id: string) => {
    if (busy) return;
    setRawConfig('');
    setCopied(false);
    const cfg = await onGetConfiguration(id);
    setRawConfig(cfg);
  };

  const handleRevoke = async (id: string) => {
    if (busy) return;
    await onRevoke(id);
    setRawConfig('');
  };

  const handleCopy = async () => {
    if (busy || !displayConfig) return;
    try {
      await navigator.clipboard.writeText(displayConfig);
      setCopied(true);
    } catch {
      // ignore clipboard errors
    }
  };

  const activeConnections = connections.filter((c) => !c.revokedAt);

  return (
    <Sheet
      open={true}
      onCancel={onClose}
      title={t('ticketsMcpTitle')}
      size="standard"
      className="ticket-sheet ticket-mcp"
    >
      <div
        className="ticket-sheet__content"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented) {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <button
          type="button"
          className="secondary-button action-button--row ticket-sheet__done"
          onClick={onClose}
        >
          {t('commonDone')}
        </button>

        <p className="tickets-muted">
          {t('ticketsMcpIntro')}
        </p>

        <div className="ticket-mcp__form">
          <input
            aria-label={t('ticketsMcpConnectionNameAria')}
            className="ui-field"
            maxLength={160}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleCreateConnection();
              }
            }}
          />

          <span className="ticket-mcp__read-only">
            <button
              type="button"
              role="switch"
              aria-label={t('ticketsMcpReadOnly')}
              aria-checked={readOnly}
              className="ui-switch"
              disabled={busy}
              onClick={() => setReadOnly((v) => !v)}
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
            <span aria-hidden="true">{t('ticketsMcpReadOnly')}</span>
          </span>

          <button
            type="button"
            className="primary-button action-button--row"
            disabled={busy || !name.trim()}
            onClick={() => void handleCreateConnection()}
          >
            {t('ticketsMcpCreateConnection')}
          </button>
        </div>

        {rawConfig ? (
          <div className="ticket-mcp__config">
            <fieldset aria-label={t('ticketsMcpFormatAria')} className="ui-segmented">
              <button
                type="button"
                aria-pressed={format === 'json'}
                className="ui-segmented__item"
                onClick={() => {
                  setFormat('json');
                  setCopied(false);
                }}
              >
                {format === 'json' ? <SegmentedIndicator group="mcp-format" /> : null}
                <span className="ui-segmented__label" data-label="JSON">
                  JSON
                </span>
              </button>
              <button
                type="button"
                aria-pressed={format === 'codex'}
                className="ui-segmented__item"
                onClick={() => {
                  setFormat('codex');
                  setCopied(false);
                }}
              >
                {format === 'codex' ? <SegmentedIndicator group="mcp-format" /> : null}
                <span className="ui-segmented__label" data-label="Codex TOML">
                  Codex TOML
                </span>
              </button>
            </fieldset>

            <pre className="tickets-config">{displayConfig}</pre>

            <button
              type="button"
              className="secondary-button action-button--row"
              disabled={busy}
              onClick={() => void handleCopy()}
            >
              {copied ? t('commonCopied') : t('ticketsMcpCopyConfig')}
            </button>

            <p className="tickets-muted">
              {t('ticketsMcpConfigHint')}
            </p>
          </div>
        ) : null}

        <h2>{t('ticketsMcpConnectionsHeading')}</h2>
        <ul className="ticket-mcp__grants">
          {activeConnections.map((conn) => (
            <li key={conn.id} className="ticket-mcp__grant">
              <span>
                {conn.name}
                <span className="tickets-muted">
                  {' '}
                  · {conn.readOnly ? t('ticketsMcpReadOnly') : t('ticketsMcpReadWrite')}
                </span>
              </span>
              <button
                type="button"
                aria-label={t('ticketsMcpShowConfigAria', { name: conn.name })}
                className="secondary-button action-button--row"
                disabled={busy}
                onClick={() => void handleShowConfig(conn.id)}
              >
                {t('ticketsMcpShowConfig')}
              </button>
              <button
                type="button"
                aria-label={t('ticketsMcpRevokeAria', { name: conn.name })}
                className="secondary-button action-button--row"
                disabled={busy}
                onClick={() => void handleRevoke(conn.id)}
              >
                {t('ticketsMcpRevoke')}
              </button>
            </li>
          ))}
        </ul>

        <p className="tickets-muted">
          {t('ticketsMcpPrivacyNote')}
        </p>
      </div>
    </Sheet>
  );
};
