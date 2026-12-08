import React from 'react';
import { SunIcon, MoonIcon, RefreshCwIcon } from './icons';
import type { UpdateCheckResult, TelemetryPrefs } from './types';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { PrivacyPolicyCard } from './PrivacyPolicyCard';

import { CURRENT_APP_VERSION } from '../../../hooks/useAppUpdater';
import { useMessages } from '../../../lib/i18n';
import { settingsCoreMessages } from '../../../lib/i18n/messages/settingsCore';

interface GeneralTabProps {
  mode: 'dark' | 'light';
  autoSaveFiles: boolean;
  automaticUpdates: boolean;
  updateInfo: UpdateCheckResult | null;
  updateChecked: boolean;
  isCheckingUpdate: boolean;
  currentVersion?: string;
  telemetryPrefs?: TelemetryPrefs;
  onToggleMode: (mode: 'dark' | 'light') => void;
  onToggleAutoSave: () => void;
  onToggleAutomaticUpdates: () => void;
  onCheckUpdate: () => void;
  onUpdateAndRestart?: () => void;
  onToggleTelemetry?: (key: 'analytics' | 'diagnostics') => void;
}

export const GeneralTab: React.FC<GeneralTabProps> = ({
  mode,
  autoSaveFiles,
  automaticUpdates,
  updateInfo,
  updateChecked,
  isCheckingUpdate,
  currentVersion = CURRENT_APP_VERSION,
  telemetryPrefs = { diagnostics: false, analytics: false },
  onToggleMode,
  onToggleAutoSave,
  onToggleAutomaticUpdates,
  onCheckUpdate,
  onUpdateAndRestart,
  onToggleTelemetry,
}) => {
  const { locale, setLocale, t } = useMessages(settingsCoreMessages);

  return (
    <>
      {/* 1. Appearance Section */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('appearanceSection')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('languageTitle')}</h3>
              <p>{t('languageDescription')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset
                aria-label={t('interfaceLanguageAria')}
                className="ui-segmented"
              >
                <button
                  aria-pressed={locale === 'es'}
                  className="ui-segmented__item"
                  data-testid="settings-language-es"
                  onClick={() => setLocale('es')}
                  type="button"
                >
                  {locale === 'es' && <SegmentedIndicator group="settings-general-language" />}
                  <span>Español</span>
                </button>
                <button
                  aria-pressed={locale === 'en'}
                  className="ui-segmented__item"
                  data-testid="settings-language-en"
                  onClick={() => setLocale('en')}
                  type="button"
                >
                  {locale === 'en' && <SegmentedIndicator group="settings-general-language" />}
                  <span>English</span>
                </button>
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('modeTitle')}</h3>
              <p>{t('modeDescription')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('colorModeAria')} className="ui-segmented">
                <button
                  aria-pressed={mode === 'light'}
                  className="ui-segmented__item"
                  onClick={() => onToggleMode('light')}
                  type="button"
                >
                  {mode === 'light' && <SegmentedIndicator group="settings-general-mode" />}
                  <span aria-hidden="true" className="ui-segmented__icon">
                    <SunIcon size={12} strokeWidth={2} />
                  </span>
                  <span>{t('modeLight')}</span>
                </button>
                <button
                  aria-pressed={mode === 'dark'}
                  className="ui-segmented__item"
                  onClick={() => onToggleMode('dark')}
                  type="button"
                >
                  {mode === 'dark' && <SegmentedIndicator group="settings-general-mode" />}
                  <span aria-hidden="true" className="ui-segmented__icon">
                    <MoonIcon size={12} strokeWidth={2} />
                  </span>
                  <span>{t('modeDark')}</span>
                </button>
              </fieldset>
            </div>
          </div>

        </div>
      </section>

      {/* 2. Files Section */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('filesWorkspaceSection')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('autoSaveTitle')}</h3>
              <p>{t('autoSaveDescription')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-checked={autoSaveFiles}
                aria-label={t('autoSaveAria')}
                className="ui-switch"
                onClick={onToggleAutoSave}
                role="switch"
                type="button"
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Updates Section */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('softwareUpdatesSection')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('autoDownloadTitle')}</h3>
              <p>{t('autoDownloadDescription')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-checked={automaticUpdates}
                aria-label={t('autoUpdatesAria')}
                className="ui-switch"
                onClick={onToggleAutomaticUpdates}
                role="switch"
                type="button"
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('versionStatusTitle')}</h3>
              <p aria-live="polite">
                {updateInfo?.available
                  ? t('versionAvailableInstall', { version: updateInfo.version ?? '' })
                  : updateChecked
                  ? t('versionUpToDate', { version: currentVersion })
                  : t('versionOfficialChannel', { version: currentVersion })}
              </p>
            </div>
            <div className="settings-row__control" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {updateInfo?.available && onUpdateAndRestart && (
                <button
                  className="primary-button"
                  onClick={onUpdateAndRestart}
                  type="button"
                  style={{
                    height: 'var(--vl-control-md, 32px)',
                    padding: '0 12px',
                    fontSize: '12px',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                  }}
                >
                  {t('updateAndRestart')}
                </button>
              )}
              <button
                className="secondary-button"
                disabled={isCheckingUpdate}
                onClick={onCheckUpdate}
                type="button"
                style={{
                  height: 'var(--vl-control-md, 32px)',
                  padding: '0 12px',
                  fontSize: '12px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {isCheckingUpdate ? (
                  <>
                    <RefreshCwIcon className="animate-spin" size={12} />
                    <span>{t('checkingUpdates')}</span>
                  </>
                ) : (
                  t('checkForUpdates')
                )}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Local Privacy & Diagnostics */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('privacyDiagnosticsSection')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('localDiagnosticsTitle')}</h3>
              <p>{t('localDiagnosticsDescription')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-checked={telemetryPrefs.diagnostics}
                aria-label={t('localDiagnosticsAria')}
                className="ui-switch"
                onClick={() => onToggleTelemetry?.('diagnostics')}
                role="switch"
                type="button"
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <PrivacyPolicyCard />

      <p className="settings-note settings-footer">
        {t('nativeEditionFooter', { version: currentVersion })}
      </p>
    </>
  );
};
