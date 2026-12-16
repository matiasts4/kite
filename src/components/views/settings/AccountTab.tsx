import React, { useCallback, useEffect, useState } from 'react';
import { openSettingsTab } from '../../../lib/settingsNav';
import {
  listDetectedCliAccounts,
  type DetectedCliAccount,
} from '../../../lib/ipc';
import {
  canonicalVaultProvider,
  resolveLiveAccountEmail,
} from '../../../lib/accounts/accountVaultStore';
import { useAccountVault } from '../../../lib/accounts/useAccountVault';
import { BrandLogo } from '../../ui/BrandLogo';
import { AccountSwitcherModal } from '../../quota/AccountSwitcherModal';
import { useSettingsNavigation } from './settingsNavigation';
import { MULTI_ACCOUNT_PROVIDERS } from './AccountVault';
import { CheckIcon, XIcon } from './icons';
import { PrivacyPolicyCard } from './PrivacyPolicyCard';
import { useMessages } from '../../../lib/i18n';
import { settingsCoreMessages } from '../../../lib/i18n/messages/settingsCore';

export interface AccountTabProps {
  accountName?: string;
  accountEmail?: string;
  accountTier?: string;
  accountTierPaid?: boolean;
  creditsLabel?: string | null;
  creditsDetail?: string;
  creditsCycle?: { remaining: number; included: number } | null;
  creditsLevel?: 'ok' | 'low' | 'empty' | null;
  creditsError?: boolean;
  creditsLoading?: boolean;
  signingOut?: boolean;
  onRetryCredits?: () => void;
  onSignOut?: () => void;
  onOpenTerms?: () => void;
  onOpenPrivacy?: () => void;
}

const DETECTED_ACCOUNTS_SWR_KEY = 'kite_detected_cli_accounts_swr_v1';

function readCachedDetectedAccounts(): DetectedCliAccount[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DETECTED_ACCOUNTS_SWR_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const AccountTab: React.FC<AccountTabProps> = ({
  accountName = 'Kite User',
  accountEmail = 'local@kite.dev',
}) => {
  const { t } = useMessages(settingsCoreMessages);
  const [detectedAccounts, setDetectedAccounts] = useState<DetectedCliAccount[]>(() =>
    readCachedDetectedAccounts()
  );
  const [loadingDetected, setLoadingDetected] = useState(false);
  const settingsNav = useSettingsNavigation();
  const [localSwitcherProvider, setLocalSwitcherProvider] = useState<{ id: string; label: string } | null>(null);
  const switcherProvider: { id: string; label: string } | null = settingsNav.isInSettings
    ? settingsNav.activeSubviewKey?.startsWith('account-switcher:')
      ? (() => {
          const id = settingsNav.activeSubviewKey.slice('account-switcher:'.length);
          const match = MULTI_ACCOUNT_PROVIDERS.find((p) => p.id === id);
          return { id, label: match?.label || id };
        })()
      : null
    : localSwitcherProvider;
  const antigravityVault = useAccountVault('antigravity', { autoLoad: false });
  const avatarLetter = (accountName || 'K').trim().charAt(0).toUpperCase();

  const loadDetectedAccounts = useCallback(async () => {
    setLoadingDetected(true);
    try {
      const accounts = await listDetectedCliAccounts();
      setDetectedAccounts(accounts);
      try {
        const serialized = JSON.stringify(accounts);
        if (localStorage.getItem(DETECTED_ACCOUNTS_SWR_KEY) !== serialized) {
          localStorage.setItem(DETECTED_ACCOUNTS_SWR_KEY, serialized);
        }
      } catch {
        /* ignore storage errors */
      }
    } catch (err) {
      console.warn('Error loading detected CLI accounts:', err);
    } finally {
      setLoadingDetected(false);
    }
  }, []);

  useEffect(() => {
    void loadDetectedAccounts();
  }, [loadDetectedAccounts]);

  useEffect(() => {
    let cancelled = false;
    let scheduled = false;
    const onAccountsChanged = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (!cancelled) {
          void loadDetectedAccounts();
        }
      });
    };
    window.addEventListener('kite:accounts-changed', onAccountsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:accounts-changed', onAccountsChanged);
    };
  }, [loadDetectedAccounts]);

  return (
    <>
      {/* 1. Sesión y Perfil Local */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('accountSystemProfileSection')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-account">
            <span aria-hidden="true" className="settings-account__avatar">
              {avatarLetter}
            </span>
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <span className="settings-account__name">{accountName}</span>
              </h3>
              <p className="settings-account__email">{accountEmail}</p>
            </div>
            <div className="settings-row__control">
              <button
                className="secondary-button"
                onClick={() => openSettingsTab('quotas')}
                type="button"
                style={{ height: '28px', padding: '0 12px', fontSize: '12px' }}
                title={t('accountVaultButtonTitle')}
              >
                {t('accountVaultButton')}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Sesiones CLI heredadas en el sistema (Auto-detectadas) */}
      <section className="settings-group">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '8px' }}>
          <div>
            <h2 className="settings-group__title" style={{ margin: 0 }}>
              {t('accountCliSessionsTitle')}
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
              {t('accountCliSessionsDescription')}
            </p>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={loadDetectedAccounts}
            disabled={loadingDetected}
            style={{ height: '26px', padding: '0 10px', fontSize: '11px', flexShrink: 0 }}
          >
            {loadingDetected ? t('accountScanning') : t('accountRescan')}
          </button>
        </div>



        <div className="ui-card" style={{ display: 'flex', flexDirection: 'column' }}>
          {detectedAccounts.length === 0 && !loadingDetected && (
            <div className="ui-card__row settings-row">
              <p className="settings-row__detail" style={{ color: 'var(--text-secondary)' }}>
                {t('accountEmptyCliSessions')}
              </p>
            </div>
          )}

          {detectedAccounts.map((acc) => {
            const isAuth = acc.authState === 'authenticated';
            const isInstalled = acc.authState !== 'not_installed';
            const liveVaultLabel =
              canonicalVaultProvider(acc.provider) === 'antigravity' && antigravityVault.hasLoadedOnce
                ? resolveLiveAccountEmail(antigravityVault)
                : null;
            const resolvedAccountLabel = liveVaultLabel || acc.accountLabel;

            return (
              <div
                key={acc.provider}
                className="ui-card__row settings-row"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '12px 16px',
                  borderBottom: '1px solid var(--block-stroke, rgba(255,255,255,0.06))',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0, flex: 1 }}>
                  <div style={{ width: '28px', height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <BrandLogo engine={acc.provider} size={24} />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 600, fontSize: '13px', color: 'var(--text-primary)' }}>
                        {acc.displayName}
                      </span>
                      {acc.planName && (
                        <span style={{ fontSize: '11px', padding: '1px 6px', borderRadius: '4px', background: 'var(--chip-fill)', color: 'var(--text-secondary)' }}>
                          {acc.planName}
                        </span>
                      )}
                      {isAuth ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 7px', borderRadius: '4px', fontSize: '11px', fontWeight: 500, background: 'var(--running-tint)', color: 'var(--running-text, var(--status-running))', border: '1px solid var(--block-stroke)' }}>
                          <CheckIcon size={11} strokeWidth={2.5} />
                          <span>{t('accountActiveSession')}</span>
                        </span>
                      ) : isInstalled ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 7px', borderRadius: '4px', fontSize: '11px', fontWeight: 500, background: 'var(--warning-tint)', color: 'var(--warning-text, var(--warning))', border: '1px solid var(--block-stroke)' }}>
                          <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--warning-text, var(--warning))', display: 'inline-block' }} />
                          <span>{t('accountCliInstalled')}</span>
                        </span>
                      ) : (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 7px', borderRadius: '4px', fontSize: '11px', fontWeight: 500, background: 'var(--chip-fill)', color: 'var(--text-secondary)', border: '1px solid var(--block-stroke)' }}>
                          <XIcon size={11} strokeWidth={2.5} />
                          <span>{t('accountNotInstalled')}</span>
                        </span>
                      )}
                    </div>

                    <p style={{ margin: '3px 0 0', fontSize: '12px', color: isAuth ? 'var(--text-primary)' : 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {resolvedAccountLabel ? (
                        <strong>{resolvedAccountLabel}</strong>
                      ) : (
                        <span>{t('accountNoActiveCliSession')}</span>
                      )}
                      {acc.details && (
                        <span style={{ marginLeft: '6px', color: 'var(--text-secondary)', fontSize: '11px' }}>
                          · {acc.details}
                        </span>
                      )}
                    </p>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>


                  {MULTI_ACCOUNT_PROVIDERS.some((p) => p.id === acc.provider) && (
                    <button
                      className="secondary-button"
                      onClick={() => {
                        if (settingsNav.isInSettings) {
                          settingsNav.pushSubview(`account-switcher:${acc.provider}`, acc.displayName);
                        } else {
                          setLocalSwitcherProvider({ id: acc.provider, label: acc.displayName });
                        }
                      }}
                      type="button"
                      style={{ height: '28px', padding: '0 10px', fontSize: '12px' }}
                      title={t('accountSwitchManageTitle', { provider: acc.displayName })}
                    >
                      {t('accountAccountsButton')}
                    </button>
                  )}

                  <button
                    className="secondary-button"
                    onClick={() => openSettingsTab('quotas')}
                    type="button"
                    style={{ height: '28px', padding: '0 12px', fontSize: '12px' }}
                    title={t('accountViewQuotaTitle', { provider: acc.displayName })}
                  >
                    {t('accountViewQuotaButton')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <PrivacyPolicyCard />
      {switcherProvider && (
        <AccountSwitcherModal
          provider={switcherProvider.id}
          providerLabel={switcherProvider.label}
          isOpen={!!switcherProvider}
          presentation={settingsNav.isInSettings ? 'inline' : 'modal'}
          onClose={() => {
            if (settingsNav.isInSettings) {
              settingsNav.exitSubview();
            } else {
              setLocalSwitcherProvider(null);
            }
          }}
          onAccountSwitched={() => {
            void loadDetectedAccounts();
          }}
        />
      )}
    </>
  );
};
