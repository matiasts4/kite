import React, { useState } from 'react';
import {
  SendIcon,
  CpuIcon,
  CompassIcon,
  ChevronDownIcon,
  MessageSquareIcon,
} from './ChatIcons';
import {
  ChatProvider,
  ChatMode,
  ExtendedChatThread,
  PROVIDER_CATALOG,
} from './types';
import { ThemeHeroFigure } from '../../theme/ThemeHeroFigure';
import { useMessages } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

const MODE_KEY_MAP = {
  readOnly: { title: 'mode_readOnly_title', detail: 'mode_readOnly_detail' },
  acceptEdits: { title: 'mode_acceptEdits_title', detail: 'mode_acceptEdits_detail' },
  fullAccess: { title: 'mode_fullAccess_title', detail: 'mode_fullAccess_detail' },
} as const;

export interface ChatHomeProps {
  onStartThread: (prompt: string, provider: ChatProvider, mode: ChatMode, model?: string) => void;
  knownThreads?: ExtendedChatThread[];
  onSelectThread?: (threadId: string) => void;
}

export const ChatHome: React.FC<ChatHomeProps> = ({
  onStartThread,
  knownThreads = [],
  onSelectThread,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [prompt, setPrompt] = useState('');
  const [provider, setProvider] = useState<ChatProvider>('claude');
  const [mode, setMode] = useState<ChatMode>('fullAccess');
  const [activeDropdown, setActiveDropdown] = useState<'provider' | 'mode' | null>(null);

  const providerMeta = PROVIDER_CATALOG[provider] || PROVIDER_CATALOG.claude;
  const currentModeKeys = MODE_KEY_MAP[mode] || MODE_KEY_MAP.fullAccess;

  const handleSend = () => {
    const text = prompt.trim();
    if (!text) return;
    onStartThread(text, provider, mode);
  };

  return (
    <section className="pane chat-home">
      {/* Hero Header */}
      <div className="chat-home__hero">
        <ThemeHeroFigure mood={prompt.trim().length > 0 ? 'curious' : 'idle'} variant="hero" />
        <h1>{t('chatHomeHeading')}</h1>
        <p>{t('chatHomeSubtitle')}</p>
      </div>

      {/* Composer */}
      <div className="composer">
        <label className="sr-only" htmlFor="chat-composer">
          {t('messageLabel')}
        </label>
        <textarea
          id="chat-composer"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder={t('askAnythingPlaceholder')}
          rows={2}
          autoFocus
        />

        {/* Mode selection popover */}
        {activeDropdown === 'mode' && (
          <div className="chat-select-dropdown left-32">
            <div className="chat-select-dropdown-header">{t('executionMode')}</div>
            {(['acceptEdits', 'readOnly', 'fullAccess'] as ChatMode[]).map((m) => {
              const keys = MODE_KEY_MAP[m];
              return (
                <div
                  key={m}
                  onClick={() => {
                    setMode(m);
                    setActiveDropdown(null);
                  }}
                  className={`chat-select-option ${mode === m ? 'chat-select-option--active' : ''}`}
                >
                  <span style={{ fontWeight: 'var(--weight-semibold)' }}>{t(keys.title)}</span>
                  <span className="chat-select-option__detail">{t(keys.detail)}</span>
                </div>
              );
            })}
          </div>
        )}

        {/* Provider selection popover */}
        {activeDropdown === 'provider' && (
          <div className="chat-select-dropdown left-2">
            <div className="chat-select-dropdown-header">{t('aiProvider')}</div>
            {(Object.keys(PROVIDER_CATALOG) as ChatProvider[]).map((pKey) => {
              const pMeta = PROVIDER_CATALOG[pKey];
              return (
                <div
                  key={pKey}
                  onClick={() => {
                    setProvider(pKey);
                    setActiveDropdown(null);
                  }}
                  className={`chat-select-option ${provider === pKey ? 'chat-select-option--active' : ''}`}
                >
                  <span style={{ fontWeight: 'var(--weight-semibold)' }}>{pMeta.label}</span>
                  <span className="chat-select-option__detail">{pMeta.vendor}</span>
                </div>
              );
            })}
          </div>
        )}

        {/* Composer Footer */}
        <div className="composer__footer">
          {/* Provider button */}
          <button
            type="button"
            title={t('providerSelectionTitle')}
            onClick={() => setActiveDropdown((prev) => (prev === 'provider' ? null : 'provider'))}
          >
            <CpuIcon size={14} style={{ color: 'var(--brand-purple)' }} />
            <span>{t('automaticProvider', { provider: providerMeta.label })}</span>
            <ChevronDownIcon size={10} style={{ color: 'var(--text-secondary)' }} />
          </button>

          <span className="composer__divider" />

          {/* Permissions button */}
          <button
            type="button"
            title={t('permissionsModeTitle')}
            onClick={() => setActiveDropdown((prev) => (prev === 'mode' ? null : 'mode'))}
          >
            <CompassIcon size={13} style={{ color: 'var(--accent)' }} />
            <span>{t(currentModeKeys.title)}</span>
            <ChevronDownIcon size={10} style={{ color: 'var(--text-secondary)' }} />
          </button>

          <span className="composer__spacer" />

          {/* Send button */}
          <button
            type="button"
            className="composer__send"
            disabled={!prompt.trim()}
            onClick={handleSend}
            aria-label={t('sendMessage')}
            title={prompt.trim() ? t('sendPromptTitle') : t('typeMessageTitle')}
          >
            <SendIcon size={14} />
          </button>
        </div>
      </div>

      {/* Quick recent threads if any */}
      {knownThreads.length > 0 && onSelectThread && (
        <div style={{ width: '100%', maxWidth: '720px', marginTop: 'var(--space-6)' }}>
          <div style={{ fontSize: 'var(--text-caption)', fontWeight: 'var(--weight-medium)', color: 'var(--text-secondary)', marginBottom: 'var(--space-2)', padding: '0 4px' }}>
            {t('recentConversations')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 'var(--space-2)' }}>
            {knownThreads.slice(0, 4).map((tItem) => (
              <button
                key={tItem.id}
                type="button"
                onClick={() => onSelectThread(tItem.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  padding: '10px',
                  borderRadius: 'var(--radius-card)',
                  background: 'var(--block-fill)',
                  border: '1px solid var(--block-stroke)',
                  textAlign: 'left',
                  cursor: 'pointer',
                  color: 'inherit',
                }}
              >
                <MessageSquareIcon size={13} style={{ color: 'var(--text-secondary)', flex: 'none' }} />
                <span style={{ fontSize: 'var(--text-row)', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                  {tItem.title || t('untitledThread')}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
