import React, { useMemo, useState } from 'react';
import {
  Activity,
  Bot,
  Crosshair,
  MessageSquarePlus,
  RotateCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { BrowserDomAnnotator } from './BrowserDomAnnotator';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';

export type BrowserInspectorTab = 'console' | 'network' | 'steps' | 'annotate';

export interface BrowserConsoleEntry {
  id: string;
  level: 'log' | 'info' | 'warn' | 'error' | 'debug' | string;
  text: string;
  source?: string;
  timestampMs?: number;
}

export interface BrowserNetworkEntry {
  id: string;
  method: string;
  url: string;
  status?: number | null;
  durationMs?: number | null;
  failed?: boolean;
  errorText?: string;
  timestampMs?: number;
}

export interface BrowserAgentStepEntry {
  id: string;
  stepIndex: number;
  totalSteps?: number;
  action: string;
  label: string;
  status: 'running' | 'ok' | 'error' | string;
  elapsedMs?: number;
}

export interface BrowserInspectorDrawerProps {
  open: boolean;
  activeTab?: BrowserInspectorTab;
  consoleEntries: readonly BrowserConsoleEntry[];
  networkEntries: readonly BrowserNetworkEntry[];
  agentSteps: readonly BrowserAgentStepEntry[];
  onChangeTab?: (tab: BrowserInspectorTab) => void;
  onRefresh?: () => void;
  onClear?: (tab: BrowserInspectorTab) => void;
  onClose: () => void;
  onSendToChat?: (snippet: string, meta: { kind: 'console' | 'network'; summary: string }) => void;
}

function dispatchAttachBrowserContext(snippet: string, source: 'console' | 'network'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('kite:attach-browser-context', {
      detail: {
        kind: 'diagnostic',
        source,
        text: snippet,
      },
    }),
  );
}

export const BrowserInspectorDrawer: React.FC<BrowserInspectorDrawerProps> = ({
  open,
  activeTab: controlledTab,
  consoleEntries,
  networkEntries,
  agentSteps,
  onChangeTab,
  onRefresh,
  onClear,
  onClose,
  onSendToChat,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [internalTab, setInternalTab] = useState<BrowserInspectorTab>('console');
  const [filter, setFilter] = useState('');

  const tab = controlledTab ?? internalTab;
  const setTab = (next: BrowserInspectorTab) => {
    setInternalTab(next);
    onChangeTab?.(next);
  };

  const errorCount = useMemo(
    () =>
      consoleEntries.filter((entry) => entry.level === 'error' || entry.level === 'assert').length,
    [consoleEntries],
  );

  const normalizedFilter = filter.trim().toLowerCase();

  const filteredConsole = useMemo(() => {
    if (!normalizedFilter) return consoleEntries;
    return consoleEntries.filter(
      (entry) =>
        entry.text.toLowerCase().includes(normalizedFilter) ||
        (entry.source?.toLowerCase().includes(normalizedFilter) ?? false),
    );
  }, [consoleEntries, normalizedFilter]);

  const filteredNetwork = useMemo(() => {
    if (!normalizedFilter) return networkEntries;
    return networkEntries.filter(
      (entry) =>
        entry.url.toLowerCase().includes(normalizedFilter) ||
        entry.method.toLowerCase().includes(normalizedFilter) ||
        String(entry.status ?? '').includes(normalizedFilter),
    );
  }, [networkEntries, normalizedFilter]);

  const filteredSteps = useMemo(() => {
    if (!normalizedFilter) return agentSteps;
    return agentSteps.filter(
      (step) =>
        step.label.toLowerCase().includes(normalizedFilter) ||
        step.action.toLowerCase().includes(normalizedFilter),
    );
  }, [agentSteps, normalizedFilter]);

  if (!open) return null;

  const handleSendConsoleError = (entry: BrowserConsoleEntry) => {
    const snippet = `[Browser Console ${entry.level.toUpperCase()}] ${entry.text}${
      entry.source ? `\nSource: ${entry.source}` : ''
    }`;
    dispatchAttachBrowserContext(snippet, 'console');
    onSendToChat?.(snippet, { kind: 'console', summary: entry.text });
  };

  const handleSendNetworkFailure = (entry: BrowserNetworkEntry) => {
    const statusText = entry.status != null ? String(entry.status) : 'FAILED';
    const snippet = `[Browser Network ${entry.method} ${statusText}] ${entry.url}${
      entry.errorText ? `\nError: ${entry.errorText}` : ''
    }`;
    dispatchAttachBrowserContext(snippet, 'network');
    onSendToChat?.(snippet, { kind: 'network', summary: `${entry.method} ${entry.url}` });
  };

  return (
    <section
      className="browser-inspector-drawer"
      aria-label={t('browserInspectorAria')}
      data-testid="browser-inspector-drawer"
    >
      <div className="browser-inspector-drawer__header">
        <div className="browser-inspector-drawer__tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'console'}
            className={`browser-inspector-drawer__tab${tab === 'console' ? ' browser-inspector-drawer__tab--active' : ''}`}
            data-testid="browser-inspector-tab-console"
            onClick={() => setTab('console')}
          >
            <Terminal size={12} aria-hidden="true" />
            <span>{t('browserInspectorTabConsole')}</span>
            {errorCount > 0 && (
              <span className="browser-inspector-drawer__badge">{errorCount}</span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'network'}
            className={`browser-inspector-drawer__tab${tab === 'network' ? ' browser-inspector-drawer__tab--active' : ''}`}
            data-testid="browser-inspector-tab-network"
            onClick={() => setTab('network')}
          >
            <Activity size={12} aria-hidden="true" />
            <span>{t('browserInspectorTabNetwork')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'steps'}
            className={`browser-inspector-drawer__tab${tab === 'steps' ? ' browser-inspector-drawer__tab--active' : ''}`}
            data-testid="browser-inspector-tab-steps"
            onClick={() => setTab('steps')}
          >
            <Bot size={12} aria-hidden="true" />
            <span>{t('browserInspectorTabSteps')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'annotate'}
            className={`browser-inspector-drawer__tab${tab === 'annotate' ? ' browser-inspector-drawer__tab--active' : ''}`}
            data-testid="browser-inspector-tab-annotate"
            onClick={() => setTab('annotate')}
          >
            <Crosshair size={12} aria-hidden="true" />
            <span>Annotate</span>
          </button>
        </div>

        <div className="browser-inspector-drawer__controls">
          <input
            type="text"
            className="browser-inspector-drawer__filter"
            placeholder={t('browserInspectorFilterPlaceholder')}
            aria-label={t('browserInspectorFilterPlaceholder')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {onRefresh && (
            <button
              type="button"
              className="browser-inspector-drawer__icon-btn"
              aria-label={t('commonRefresh')}
              title={t('commonRefresh')}
              onClick={onRefresh}
            >
              <RotateCw size={12} />
            </button>
          )}
          {onClear && (
            <button
              type="button"
              className="browser-inspector-drawer__icon-btn"
              aria-label={t('browserInspectorClear')}
              title={t('browserInspectorClear')}
              onClick={() => onClear(tab)}
            >
              <Trash2 size={12} />
            </button>
          )}
          <button
            type="button"
            className="browser-inspector-drawer__icon-btn"
            aria-label={t('commonClose')}
            title={t('commonClose')}
            data-testid="browser-inspector-close-btn"
            onClick={onClose}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="browser-inspector-drawer__body">
        {tab === 'console' && (
          filteredConsole.length === 0 ? (
            <p className="browser-inspector-drawer__empty">{t('browserInspectorEmptyConsole')}</p>
          ) : (
            <ul className="browser-inspector-drawer__list">
              {filteredConsole.map((entry) => {
                const isError = entry.level === 'error' || entry.level === 'assert';
                const isWarn = entry.level === 'warn';
                return (
                  <li
                    key={entry.id}
                    className={`browser-inspector-drawer__row${
                      isError
                        ? ' browser-inspector-drawer__row--error'
                        : isWarn
                          ? ' browser-inspector-drawer__row--warn'
                          : ''
                    }`}
                  >
                    <span className="browser-inspector-drawer__level">{entry.level}</span>
                    <span className="browser-inspector-drawer__text">{entry.text}</span>
                    {entry.source && (
                      <span className="browser-inspector-drawer__meta">{entry.source}</span>
                    )}
                    {isError && (
                      <button
                        type="button"
                        className="browser-inspector-drawer__send-btn"
                        data-testid="browser-inspector-send-chat-btn"
                        onClick={() => handleSendConsoleError(entry)}
                      >
                        <MessageSquarePlus size={11} aria-hidden="true" />
                        <span>{t('browserInspectorSendToChat')}</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        )}

        {tab === 'network' && (
          filteredNetwork.length === 0 ? (
            <p className="browser-inspector-drawer__empty">{t('browserInspectorEmptyNetwork')}</p>
          ) : (
            <ul className="browser-inspector-drawer__list">
              {filteredNetwork.map((entry) => {
                const isFailed = Boolean(entry.failed) || (entry.status != null && entry.status >= 400);
                return (
                  <li
                    key={entry.id}
                    className={`browser-inspector-drawer__row${
                      isFailed ? ' browser-inspector-drawer__row--error' : ''
                    }`}
                  >
                    <span className="browser-inspector-drawer__method">{entry.method}</span>
                    <span
                      className={`browser-inspector-drawer__status${
                        isFailed ? ' browser-inspector-drawer__status--fail' : ''
                      }`}
                    >
                      {entry.status ?? 'ERR'}
                    </span>
                    <span className="browser-inspector-drawer__text">{entry.url}</span>
                    {entry.durationMs != null && (
                      <span className="browser-inspector-drawer__meta">{entry.durationMs}ms</span>
                    )}
                    {isFailed && (
                      <button
                        type="button"
                        className="browser-inspector-drawer__send-btn"
                        data-testid="browser-inspector-send-chat-btn"
                        onClick={() => handleSendNetworkFailure(entry)}
                      >
                        <MessageSquarePlus size={11} aria-hidden="true" />
                        <span>{t('browserInspectorSendToChat')}</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        )}

        {tab === 'steps' && (
          filteredSteps.length === 0 ? (
            <p className="browser-inspector-drawer__empty">{t('browserInspectorEmptySteps')}</p>
          ) : (
            <ul className="browser-inspector-drawer__list">
              {filteredSteps.map((step) => (
                <li key={step.id} className="browser-inspector-drawer__row">
                  <span className="browser-inspector-drawer__step-idx">
                    #{step.stepIndex}
                    {step.totalSteps ? `/${step.totalSteps}` : ''}
                  </span>
                  <span
                    className={`browser-inspector-drawer__status${
                      step.status === 'error' ? ' browser-inspector-drawer__status--fail' : ''
                    }`}
                  >
                    {step.status}
                  </span>
                  <span className="browser-inspector-drawer__text">{step.label}</span>
                  {step.elapsedMs != null && (
                    <span className="browser-inspector-drawer__meta">{step.elapsedMs}ms</span>
                  )}
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'annotate' && (
          <BrowserDomAnnotator region="right-dock" />
        )}
      </div>
    </section>
  );
};
