import React from 'react';
import { FileDiff, FolderPlus, Server, Sparkles, Terminal } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { codeTerminalMessages } from '../../lib/i18n/messages/codeTerminal';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import './code-workbench.css';

export interface CodeHomeProps {
  onAddWorkspace: () => void;
  onConnectSsh?: () => void;
  isAdding?: boolean;
}

export const CodeHome: React.FC<CodeHomeProps> = ({
  onAddWorkspace,
  onConnectSsh,
  isAdding = false,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  const handleConnectSsh = () => {
    if (onConnectSsh) {
      onConnectSsh();
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:open-ssh-modal'));
    }
  };

  return (
    <section className="empty-surface pane empty-roster-surface code-home">
      <div className="code-home__card">
        <ThemeHeroFigure variant="hero" />
        <span className="code-home__eyebrow">{t('codeHomeEyebrow')}</span>
        <div className="empty-surface__copy">
          <h1>{t('codeHomeTitle')}</h1>
          <p>{t('codeHomeSubtitle')}</p>
        </div>
        <div className="code-home__actions">
          <button
            className="primary-button"
            onClick={onAddWorkspace}
            disabled={isAdding}
            type="button"
          >
            <FolderPlus size={14} aria-hidden="true" />
            {isAdding ? t('codeHomeAddingWorkspace') : t('codeHomeAddWorkspace')}
          </button>
          <button
            className="secondary-button"
            onClick={handleConnectSsh}
            type="button"
          >
            <Server size={14} aria-hidden="true" />
            {t('codeHomeConnectSsh')}
          </button>
        </div>

        <div className="code-home__features">
          <div className="code-home__feature">
            <div className="code-home__feature-head">
              <Terminal size={14} aria-hidden="true" />
              <span>{t('codeHomeFeatureTerminalsTitle')}</span>
            </div>
            <p>{t('codeHomeFeatureTerminalsDesc')}</p>
          </div>
          <div className="code-home__feature">
            <div className="code-home__feature-head">
              <Sparkles size={14} aria-hidden="true" />
              <span>{t('codeHomeFeatureAgentsTitle')}</span>
            </div>
            <p>{t('codeHomeFeatureAgentsDesc')}</p>
          </div>
          <div className="code-home__feature">
            <div className="code-home__feature-head">
              <FileDiff size={14} aria-hidden="true" />
              <span>{t('codeHomeFeatureDiffsTitle')}</span>
            </div>
            <p>{t('codeHomeFeatureDiffsDesc')}</p>
          </div>
        </div>
      </div>
    </section>
  );
};
