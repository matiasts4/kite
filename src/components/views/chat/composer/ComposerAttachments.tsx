import React from 'react';
import '../styles/composer-attachments.css';
import { CloseIcon, FileCodeIcon, FolderIcon } from '../ChatIcons';
import { AttachmentPreviewThumb, isImageAttachment } from '../attachmentPreview';
import { formatBytes, type ChatAttachment } from '../types';
import { openFileInRightDock } from '../../../../lib/filePreviewNav';
import { useMessages } from '../../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../../lib/i18n/messages/chatComposerTools';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface ComposerAttachmentsProps {
  attachments: ChatAttachment[];
  workspaceId?: string | null;
  onRemoveAttachment: (resourceId: string) => void;
}

export const ComposerAttachments: React.FC<ComposerAttachmentsProps> = ({
  attachments,
  workspaceId = null,
  onRemoveAttachment,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const { t: tCore } = useMessages(chatViewCoreMessages);
  if (attachments.length === 0) return null;

  return (
    <div className="kite-composer-attachments">
      {attachments.map((att) => {
        const isDir = Boolean(att.isDirectory);
        const isImg = isImageAttachment(att);
        const openCandidate = (att.path || att.displayName || '').trim();
        const openAttachment = () => {
          if (!openCandidate) return;
          openFileInRightDock({
            candidate: openCandidate,
            workspaceId: workspaceId ?? null,
            ...(isDir ? { isDirectory: true } : {}),
          });
        };

        if (isImg) {
          const tileTitle = att.byteSize
            ? `${att.displayName} (${formatBytes(att.byteSize)})`
            : att.displayName;
          return (
            <div key={att.resourceId} className="kite-composer-attachment-tile">
              <button
                type="button"
                className="kite-composer-attachment-tile-open"
                data-path-kind="file"
                title={openCandidate ? `${tileTitle} — ${tCore('clickOpenFile')}` : tileTitle}
                onClick={openAttachment}
              >
                <AttachmentPreviewThumb
                  attachment={att}
                  alt={att.displayName}
                  className="kite-composer-attachment-thumb kite-composer-attachment-thumb--tile"
                  fallback={<FileCodeIcon size={16} className="kite-composer-attachment-file-icon" />}
                />
              </button>
              <button
                type="button"
                onClick={() => onRemoveAttachment(att.resourceId)}
                title={t('removeAttachment')}
                aria-label={t('removeAttachment')}
                className="kite-composer-attachment-remove kite-composer-attachment-remove--tile"
              >
                <CloseIcon size={10} strokeWidth={2.2} />
              </button>
            </div>
          );
        }

        const fallbackIcon = isDir ? (
          <FolderIcon size={13} className="kite-composer-attachment-folder-icon" />
        ) : (
          <FileCodeIcon size={13} className="kite-composer-attachment-file-icon" />
        );

        return (
          <div
            key={att.resourceId}
            className={
              isDir
                ? 'kite-composer-attachment-chip kite-composer-attachment-chip--folder'
                : 'kite-composer-attachment-chip'
            }
          >
            <button
              type="button"
              className="kite-composer-attachment-open"
              data-path-kind={isDir ? 'folder' : 'file'}
              title={
                openCandidate
                  ? `${att.displayName} — ${isDir ? tCore('clickOpenFolder') : tCore('clickOpenFile')}`
                  : att.displayName
              }
              onClick={openAttachment}
            >
              <AttachmentPreviewThumb
                attachment={att}
                alt={att.displayName}
                className="kite-composer-attachment-thumb"
                fallback={fallbackIcon}
              />
              <span className="kite-composer-attachment-name">{att.displayName}</span>
              {att.byteSize ? (
                <span className="kite-composer-attachment-size">
                  {formatBytes(att.byteSize)}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => onRemoveAttachment(att.resourceId)}
              title={t('removeAttachment')}
              aria-label={t('removeAttachment')}
              className="kite-composer-attachment-remove"
            >
              <CloseIcon size={11} strokeWidth={2} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
