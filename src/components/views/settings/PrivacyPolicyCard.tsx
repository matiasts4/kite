import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useMessages } from '../../../lib/i18n';
import { settingsCoreMessages } from '../../../lib/i18n/messages/settingsCore';

export type LegalNoticeKind = 'privacy' | 'terms';

export const LegalNoticeModal: React.FC<{
  kind: LegalNoticeKind;
  onClose: () => void;
}> = ({ kind, onClose }) => {
  const { t } = useMessages(settingsCoreMessages);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      className="legal-notice"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="legal-notice__panel" onClick={(event) => event.stopPropagation()}>
        <h3 className="legal-notice__title">
          {kind === 'privacy' ? t('legalPrivacyTitle') : t('legalTermsTitle')}
        </h3>
        <div className="legal-notice__body">
          {kind === 'privacy' ? (
            <p>
              {t('legalPrivacyBodyPrefix')}
              <strong>{t('legalPrivacyBodyHighlight')}</strong>
              {t('legalPrivacyBodySuffix')}
            </p>
          ) : (
            <p>{t('legalTermsBody')}</p>
          )}
        </div>
        <div className="legal-notice__actions">
          <button type="button" className="settings-control ui-button ui-button--primary" onClick={onClose}>
            {t('legalAcknowledge')}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;

  return createPortal(
    content,
    document.querySelector('.app-frame--scaled') ?? document.body
  );
};

/** Shared privacy and terms entry. Does not mount CLI session lists. */
export const PrivacyPolicyCard: React.FC = () => {
  const { t } = useMessages(settingsCoreMessages);
  const [legalModal, setLegalModal] = useState<LegalNoticeKind | null>(null);

  return (
    <>
      <section className="settings-group">
        <h2 className="settings-group__title">{t('policiesPrivacySection')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('localPrivacyCommitmentTitle')}</h3>
              <p className="settings-row__detail">{t('localPrivacyCommitmentDetail')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-label={t('viewPrivacyAria')}
                className="settings-control ui-button"
                onClick={() => setLegalModal('privacy')}
                type="button"
              >
                {t('viewDetails')}
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('termsOfUseTitle')}</h3>
              <p className="settings-row__detail">{t('termsOfUseDetail')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-label={t('viewTermsAria')}
                className="settings-control ui-button"
                onClick={() => setLegalModal('terms')}
                type="button"
              >
                {t('viewDetails')}
              </button>
            </div>
          </div>
        </div>
      </section>
      {legalModal ? <LegalNoticeModal kind={legalModal} onClose={() => setLegalModal(null)} /> : null}
    </>
  );
};
