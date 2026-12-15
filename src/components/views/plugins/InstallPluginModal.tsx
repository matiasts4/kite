import React, { useEffect, useMemo, useState } from 'react';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import {
  pickPluginInstallPath,
  type PluginRecordDto,
} from '../../../lib/ipc/pluginRuntime';
import { Modal } from '../../ui/Modal';
import { Tabs, type TabItem } from '../../ui/Tabs';
import { SettingsInlineSubview } from '../settings/settingsNavigation';

export type InstallSourceTab = 'folder' | 'git' | 'archive';

export interface InstallPluginModalProps {
  open: boolean;
  onClose: () => void;
  presentation?: 'modal' | 'inline';
  onInstallFolder: (path: string) => Promise<PluginRecordDto | unknown>;
  onInstallGit: (
    repoUrl: string,
    opts?: { gitRef?: string; subdir?: string }
  ) => Promise<PluginRecordDto | unknown>;
  onInstallArchive: (path: string) => Promise<PluginRecordDto | unknown>;
}

function formatInstallError(err: unknown, locale?: AppLocale): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return translate(routinesPluginsNotificationsMessages, 'installErrorFallback', undefined, locale);
}

export const InstallPluginModal: React.FC<InstallPluginModalProps> = ({
  open,
  onClose,
  presentation = 'modal',
  onInstallFolder,
  onInstallGit,
  onInstallArchive,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const [activeTab, setActiveTab] = useState<InstallSourceTab>('folder');
  const [folderPath, setFolderPath] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [gitRef, setGitRef] = useState('');
  const [subdir, setSubdir] = useState('');
  const [archivePath, setArchivePath] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tabItems = useMemo<TabItem[]>(
    () => [
      { id: 'folder', label: t('installTabFolder') },
      { id: 'git', label: t('installTabGit') },
      { id: 'archive', label: t('installTabArchive') },
    ],
    [t],
  );

  useEffect(() => {
    if (!open) {
      setActiveTab('folder');
      setFolderPath('');
      setRepoUrl('');
      setGitRef('');
      setSubdir('');
      setArchivePath('');
      setSubmitting(false);
      setPicking(false);
      setError(null);
    }
  }, [open]);

  const handleBrowse = async (mode: 'folder' | 'archive') => {
    if (picking || submitting) return;
    setError(null);
    setPicking(true);
    try {
      const picked = await pickPluginInstallPath(mode);
      if (picked) {
        if (mode === 'folder') {
          setFolderPath(picked);
        } else {
          setArchivePath(picked);
        }
      }
    } catch (err) {
      setError(formatInstallError(err, locale));
    } finally {
      setPicking(false);
    }
  };

  const handleInstall = async () => {
    if (submitting) return;
    setError(null);

    if (activeTab === 'folder') {
      const trimmed = folderPath.trim();
      if (!trimmed) {
        setError(t('installErrorInvalidFolder'));
        return;
      }
      setSubmitting(true);
      try {
        await onInstallFolder(trimmed);
        onClose();
      } catch (err) {
        setError(formatInstallError(err, locale));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (activeTab === 'git') {
      const trimmedUrl = repoUrl.trim();
      if (!trimmedUrl) {
        setError(t('installErrorMissingGitUrl'));
        return;
      }
      setSubmitting(true);
      try {
        await onInstallGit(trimmedUrl, {
          gitRef: gitRef.trim() || undefined,
          subdir: subdir.trim() || undefined,
        });
        onClose();
      } catch (err) {
        setError(formatInstallError(err, locale));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const trimmedArchive = archivePath.trim();
    if (!trimmedArchive) {
      setError(t('installErrorInvalidArchive'));
      return;
    }
    setSubmitting(true);
    try {
      await onInstallArchive(trimmedArchive);
      onClose();
    } catch (err) {
      setError(formatInstallError(err, locale));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitForm = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleInstall();
  };

  const footerActions = (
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
        onClick={() => void handleInstall()}
      >
        {submitting ? t('installModalSubmittingBtn') : t('installModalSubmitBtn')}
      </button>
    </>
  );

  const bodyContent = (
    <div className="install-plugin-modal">
      <Tabs
        items={tabItems}
        value={activeTab}
        onChange={(id) => {
          setActiveTab(id as InstallSourceTab);
          setError(null);
        }}
        ariaLabel={t('installMethodTabsAria')}
        size="sm"
      />

      {error ? (
        <div role="alert" className="install-plugin-modal__error">
          <span>{error}</span>
        </div>
      ) : null}

      <form className="install-plugin-modal__form" onSubmit={handleSubmitForm}>
        {activeTab === 'folder' ? (
          <div className="install-plugin-modal__field">
            <label
              className="install-plugin-modal__label"
              htmlFor="install-plugin-folder"
            >
              {t('installFolderLabel')}
            </label>
            <div className="install-plugin-modal__picker-row">
              <input
                id="install-plugin-folder"
                type="text"
                className="install-plugin-modal__input"
                placeholder={t('installFolderPlaceholder')}
                value={folderPath}
                disabled={submitting}
                onChange={(e) => {
                  setFolderPath(e.currentTarget.value);
                  if (error) setError(null);
                }}
              />
              <button
                type="button"
                className="secondary-button install-plugin-modal__browse-btn"
                disabled={picking || submitting}
                onClick={() => void handleBrowse('folder')}
              >
                {picking ? t('installPickingBtn') : t('installBrowseBtn')}
              </button>
            </div>
            <p className="install-plugin-modal__hint">
              {t('installFolderHint')}
            </p>
          </div>
        ) : null}

        {activeTab === 'git' ? (
          <div className="install-plugin-modal__git-fields">
            <div className="install-plugin-modal__field">
              <label
                className="install-plugin-modal__label"
                htmlFor="install-plugin-git-url"
              >
                {t('installGitUrlLabel')}
              </label>
              <input
                id="install-plugin-git-url"
                type="text"
                className="install-plugin-modal__input"
                placeholder={t('installGitUrlPlaceholder')}
                value={repoUrl}
                disabled={submitting}
                onChange={(e) => {
                  setRepoUrl(e.currentTarget.value);
                  if (error) setError(null);
                }}
              />
            </div>

            <div className="install-plugin-modal__two-col">
              <div className="install-plugin-modal__field">
                <label
                  className="install-plugin-modal__label"
                  htmlFor="install-plugin-git-ref"
                >
                  {t('installGitRefLabel')}
                </label>
                <input
                  id="install-plugin-git-ref"
                  type="text"
                  className="install-plugin-modal__input"
                  placeholder={t('installGitRefPlaceholder')}
                  value={gitRef}
                  disabled={submitting}
                  onChange={(e) => setGitRef(e.currentTarget.value)}
                />
              </div>

              <div className="install-plugin-modal__field">
                <label
                  className="install-plugin-modal__label"
                  htmlFor="install-plugin-git-subdir"
                >
                  {t('installGitSubdirLabel')}
                </label>
                <input
                  id="install-plugin-git-subdir"
                  type="text"
                  className="install-plugin-modal__input"
                  placeholder={t('installGitSubdirPlaceholder')}
                  value={subdir}
                  disabled={submitting}
                  onChange={(e) => setSubdir(e.currentTarget.value)}
                />
              </div>
            </div>
          </div>
        ) : null}

        {activeTab === 'archive' ? (
          <div className="install-plugin-modal__field">
            <label
              className="install-plugin-modal__label"
              htmlFor="install-plugin-archive"
            >
              {t('installArchiveLabel')}
            </label>
            <div className="install-plugin-modal__picker-row">
              <input
                id="install-plugin-archive"
                type="text"
                className="install-plugin-modal__input"
                placeholder={t('installArchivePlaceholder')}
                value={archivePath}
                disabled={submitting}
                onChange={(e) => {
                  setArchivePath(e.currentTarget.value);
                  if (error) setError(null);
                }}
              />
              <button
                type="button"
                className="secondary-button install-plugin-modal__browse-btn"
                disabled={picking || submitting}
                onClick={() => void handleBrowse('archive')}
              >
                {picking ? t('installPickingBtn') : t('installBrowseBtn')}
              </button>
            </div>
            <p className="install-plugin-modal__hint">
              {t('installArchiveHint')}
            </p>
          </div>
        ) : null}
      </form>
    </div>
  );

  if (presentation === 'inline') {
    if (!open) return null;
    return (
      <SettingsInlineSubview
        title={t('installModalTitle')}
        subtitle={t('installModalDesc')}
        parentLabel={t('pluginsTitle')}
        testId="install-plugin-inline-view"
      >
        <div className="install-plugin-inline-card">
          {bodyContent}
          <footer className="install-plugin-inline-card__footer">
            {footerActions}
          </footer>
        </div>
      </SettingsInlineSubview>
    );
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={t('installModalTitle')}
      description={t('installModalDesc')}
      closeLabel={t('installModalCloseLabel')}
      size="md"
      footer={footerActions}
    >
      {bodyContent}
    </Modal>
  );
};
