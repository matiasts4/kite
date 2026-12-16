import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  History,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  HARNESS_HOST_DISPLAY_NAMES,
  type BackupManifest,
  type HarnessProfile,
} from '../../../lib/ipc/harness';
import { useMessages } from '../../../lib/i18n';
import { harnessSettingsMessages } from '../../../lib/i18n/messages/harnessSettings';
import './harness-settings.css';

export interface HarnessBackupDrawerProps {
  open: boolean;
  backups: BackupManifest[];
  rollingBackId: string | null;
  errorMessage?: string | null;
  onClose: () => void;
  onRollback: (backupId: string) => Promise<void> | void;
}

function formatBackupTimestamp(createdAt: number, locale: string): string {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return '—';
  const millis = createdAt < 1_000_000_000_000 ? createdAt * 1000 : createdAt;
  try {
    return new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(millis));
  } catch {
    return new Date(millis).toISOString();
  }
}

export const HarnessBackupDrawer: React.FC<HarnessBackupDrawerProps> = ({
  open,
  backups,
  rollingBackId,
  errorMessage,
  onClose,
  onRollback,
}) => {
  const { locale, t } = useMessages(harnessSettingsMessages);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) {
      setConfirmingId(null);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const profileLabel = (profile: HarnessProfile): string => {
    if (profile === 'economic') return t('profileEconomic');
    if (profile === 'deep_audit') return t('profileDeepAudit');
    return t('profileBalanced');
  };

  const toggleExpanded = (backupId: string) => {
    setExpandedIds((prev) => ({ ...prev, [backupId]: !prev[backupId] }));
  };

  const drawerContent = (
    <div
      className="harness-drawer-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="harness-backup-drawer-title"
        data-testid="harness-backup-drawer"
        className="harness-drawer-panel"
      >
        <div className="harness-drawer__header">
          <div className="harness-drawer__heading">
            <span className="harness-drawer__icon">
              <History size={14} aria-hidden="true" />
            </span>
            <div className="harness-drawer__title-group">
              <h2 id="harness-backup-drawer-title" className="harness-drawer__title">
                {t('drawerTitle')}
              </h2>
              <p className="harness-drawer__desc">{t('drawerDesc')}</p>
            </div>
          </div>
          <button
            type="button"
            aria-label={t('closeButton')}
            className="chrome-button harness-btn harness-btn--icon"
            data-testid="harness-backup-drawer-close"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="harness-drawer__body">
          {errorMessage ? (
            <div className="browser-settings__banner browser-settings__banner--error" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {backups.length === 0 ? (
            <div className="harness-drawer__empty">
              <p className="harness-drawer__empty-title">{t('drawerEmptyTitle')}</p>
              <p className="harness-drawer__empty-desc">{t('drawerEmptyDesc')}</p>
            </div>
          ) : (
            backups.map((backup) => {
              const isExpanded = Boolean(expandedIds[backup.backupId]);
              const isConfirming = confirmingId === backup.backupId;
              const isRollingBack = rollingBackId === backup.backupId;

              return (
                <div
                  key={backup.backupId}
                  data-testid={`harness-backup-item-${backup.backupId}`}
                  className="harness-backup-card"
                >
                  <div className="harness-backup-card__top">
                    <div className="harness-backup-card__info">
                      <div className="harness-backup-card__badges">
                        <code className="harness-backup-card__id">{backup.backupId}</code>
                        <span className="harness-backup-card__chip">
                          {profileLabel(backup.profile)}
                        </span>
                        <span className="harness-backup-card__chip">
                          {t('drawerFilesCount', { count: backup.files.length })}
                        </span>
                      </div>
                      <p className="harness-backup-card__reason">{backup.reason}</p>
                      <div className="harness-backup-card__time">
                        <Clock size={12} aria-hidden="true" />
                        <span>{formatBackupTimestamp(backup.createdAt, locale)}</span>
                      </div>
                    </div>

                    {!isConfirming ? (
                      <button
                        type="button"
                        className="secondary-button harness-btn harness-btn--sm"
                        data-testid={`harness-rollback-btn-${backup.backupId}`}
                        disabled={Boolean(rollingBackId)}
                        onClick={() => setConfirmingId(backup.backupId)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        <span>{t('drawerRollbackButton')}</span>
                      </button>
                    ) : null}
                  </div>

                  {isConfirming ? (
                    <div className="harness-backup-card__confirm">
                      <span className="harness-backup-card__confirm-text">
                        {t('drawerRollbackConfirmPrompt')}
                      </span>
                      <div className="harness-backup-card__confirm-actions">
                        <button
                          type="button"
                          className="chrome-button harness-btn harness-btn--sm"
                          disabled={isRollingBack}
                          onClick={() => setConfirmingId(null)}
                        >
                          {t('cancelButton')}
                        </button>
                        <button
                          type="button"
                          className="primary-button harness-btn harness-btn--sm"
                          data-testid={`harness-rollback-confirm-${backup.backupId}`}
                          disabled={isRollingBack}
                          onClick={() => {
                            void Promise.resolve(onRollback(backup.backupId)).finally(() => {
                              setConfirmingId(null);
                            });
                          }}
                        >
                          {isRollingBack
                            ? t('drawerRollingBackButton')
                            : t('drawerRollbackConfirmButton')}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {backup.files.length > 0 ? (
                    <div className="harness-backup-card__files">
                      <button
                        type="button"
                        className="harness-link-btn"
                        onClick={() => toggleExpanded(backup.backupId)}
                      >
                        {isExpanded ? (
                          <ChevronDown size={12} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={12} aria-hidden="true" />
                        )}
                        <span>
                          {isExpanded ? t('drawerToggleFilesHide') : t('drawerToggleFilesShow')}
                        </span>
                      </button>

                      {isExpanded ? (
                        <ul className="harness-backup-card__file-list">
                          {backup.files.map((file) => (
                            <li
                              key={`${backup.backupId}-${file.index}-${file.targetPath}`}
                              className="harness-backup-card__file-item"
                            >
                              <FileText
                                size={11}
                                className="harness-backup-card__file-icon"
                                aria-hidden="true"
                              />
                              <span className="harness-backup-card__file-host">
                                {HARNESS_HOST_DISPLAY_NAMES[file.host] ?? file.host}
                              </span>
                              <code className="harness-backup-card__file-path">
                                {file.targetPath}
                              </code>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(drawerContent, document.body) : drawerContent;
};
