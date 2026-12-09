import React, { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { tweens } from '../../../motion/standard/tokens';
import {
  RefreshCwIcon,
  SparklesIcon,
  ArrowUpRightIcon,
  WrenchIcon,
  ShieldIcon,
  MinusIcon,
} from './icons';
import type { UpdateCheckResult } from './types';
import { CURRENT_APP_VERSION } from '../../../hooks/useAppUpdater';
import { getReleases, type ReleaseItem, type ReleaseNote } from '../../../lib/changelogData';
import { useMessages } from '../../../lib/i18n';
import { settingsCoreMessages } from '../../../lib/i18n/messages/settingsCore';

export { KITE_RELEASES as RELEASES } from '../../../lib/changelogData';

interface ChangelogTabProps {
  updateInfo: UpdateCheckResult | null;
  updateChecked: boolean;
  isCheckingUpdate: boolean;
  updateError?: string | null;
  currentVersion?: string;
  onCheckUpdate: () => void;
  onUpdateAndRestart?: () => void;
}

export const ChangelogTab: React.FC<ChangelogTabProps> = ({
  updateInfo,
  updateChecked,
  isCheckingUpdate,
  updateError,
  currentVersion = CURRENT_APP_VERSION,
  onCheckUpdate,
  onUpdateAndRestart,
}) => {
  const { t } = useMessages(settingsCoreMessages);
  const reduceMotion = useReducedMotion();
  const releases: ReleaseNote[] = useMemo(
    () => getReleases(currentVersion, updateInfo),
    [currentVersion, updateInfo]
  );
  const initialVisible = 2;
  const revealStep = 5;
  const [visibleCount, setVisibleCount] = useState(initialVisible);
  const visibleReleases = useMemo(
    () => releases.slice(0, visibleCount),
    [releases, visibleCount]
  );
  const remaining = Math.max(0, releases.length - visibleReleases.length);

  const renderKindIcon = (kind: ReleaseItem['kind']) => {
    switch (kind) {
      case 'added':
        return <SparklesIcon size={12} strokeWidth={2.2} />;
      case 'changed':
        return <ArrowUpRightIcon size={12} strokeWidth={2.2} />;
      case 'fixed':
        return <WrenchIcon size={12} strokeWidth={2.2} />;
      case 'security':
        return <ShieldIcon size={12} strokeWidth={2.2} />;
      default:
        return <MinusIcon size={12} strokeWidth={2.2} />;
    }
  };

  const getKindColorVar = (kind: ReleaseItem['kind']) => {
    switch (kind) {
      case 'added':
        return '--status-running';
      case 'changed':
        return '--accent';
      case 'fixed':
        return '--warning-text';
      case 'security':
        return '--danger-ink';
      default:
        return '--text-secondary';
    }
  };

  const getKindLabel = (kind: ReleaseItem['kind']) => {
    switch (kind) {
      case 'added':
        return t('releaseKindAdded');
      case 'changed':
        return t('releaseKindChanged');
      case 'fixed':
        return t('releaseKindFixed');
      case 'security':
        return t('releaseKindSecurity');
      default:
        return kind;
    }
  };

  return (
    <>
      {/* 1. Current Version & Update Status */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('changelogVersionStatusSection')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Kite Code v{currentVersion}</h3>
              <p>
                {updateError ? (
                  <span className="settings-changelog__error">
                    {updateError}
                  </span>
                ) : updateInfo?.available ? (
                  t('changelogUpdateAvailable', { version: updateInfo.version ?? '' })
                ) : updateChecked ? (
                  t('changelogUpdateUpToDate', { version: currentVersion })
                ) : (
                  t('changelogStandaloneRuntime', { version: currentVersion })
                )}
              </p>
            </div>
            <div className="settings-row__control">
              {updateInfo?.available && onUpdateAndRestart && (
                <button
                  className="primary-button settings-changelog__action settings-changelog__action--primary"
                  onClick={onUpdateAndRestart}
                  type="button"
                >
                  {t('aboutUpdateAndRestart')}
                </button>
              )}
              <button
                className="secondary-button settings-changelog__action"
                disabled={isCheckingUpdate}
                onClick={onCheckUpdate}
                type="button"
              >
                {isCheckingUpdate ? (
                  <>
                    <RefreshCwIcon className="animate-spin" size={13} />
                    {t('checkingUpdates')}
                  </>
                ) : (
                  t('checkForUpdates')
                )}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Chronological Release Ledger */}
      {visibleReleases.map((rel) => (
        <motion.section
          key={rel.version}
          aria-label={`Kite Code ${rel.version}`}
          className="settings-changelog__release"
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={reduceMotion ? tweens.instant : tweens.fade}
        >
          <div className="settings-changelog__heading settings-changelog__heading--split">
            <div className="settings-changelog__heading-group">
              <span className="settings-changelog__version">v{rel.version}</span>
              {rel.title && (
                <span className="settings-changelog__title">
                  — {rel.title}
                </span>
              )}
            </div>
            <div className="settings-changelog__heading-group">
              {rel.date && <span className="settings-changelog__date">{rel.date}</span>}
              {rel.isCurrent && (
                <span className="settings-badge" data-tone="running">
                  {t('releaseInstalled')}
                </span>
              )}
              {rel.isIncoming && (
                <span className="settings-badge" data-tone="accent">
                  {t('releaseAvailable')}
                </span>
              )}
            </div>
          </div>

          <div className="settings-changelog__card">
            <ul className="whats-new__items">
              {rel.items.map((item, idx) => (
                <li
                  key={idx}
                  className="whats-new__item"
                  style={{ '--kind-ink': `var(${getKindColorVar(item.kind)})` } as React.CSSProperties}
                >
                  <span className="whats-new__tile" title={getKindLabel(item.kind)}>
                    {renderKindIcon(item.kind)}
                  </span>
                  <span className="whats-new__text">{item.description}</span>
                </li>
              ))}
            </ul>
          </div>
        </motion.section>
      ))}
      {remaining > 0 || visibleCount > initialVisible ? (
        <div className="settings-changelog__pager">
          {remaining > 0 ? (
            <button
              type="button"
              className="settings-control ui-button"
              onClick={() =>
                setVisibleCount((count) => Math.min(releases.length, count + revealStep))
              }
            >
              {t('changelogShowEarlier', { remaining })}
            </button>
          ) : null}
          {visibleCount > initialVisible ? (
            <button
              type="button"
              className="settings-control ui-button"
              onClick={() => setVisibleCount(initialVisible)}
            >
              {t('changelogCollapseHistory')}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
};
