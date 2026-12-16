import React from 'react';
import { CloseIcon, FileCodeIcon, FolderIcon } from '../ChatIcons';
import { AttachmentPreviewThumb } from '../attachmentPreview';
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
        const openCandidate = (att.path || att.displayName || '').trim();
        const fallbackIcon = isDir ? (
          <FolderIcon size={13} className="kite-composer-attachment-folder-icon shrink-0" />
        ) : (
          <FileCodeIcon size={13} className="text-muted-foreground shrink-0" />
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
              onClick={() => {
                if (!openCandidate) return;
                openFileInRightDock({
                  candidate: openCandidate,
                  workspaceId: workspaceId ?? null,
                });
              }}
            >
              <AttachmentPreviewThumb
                attachment={att}
                alt={att.displayName}
                className="kite-composer-attachment-thumb"
                fallback={fallbackIcon}
              />
              <span>{att.displayName}</span>
              {att.byteSize && (
                <span className="text-2xs opacity-60 shrink-0">
                  {formatBytes(att.byteSize)}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => onRemoveAttachment(att.resourceId)}
              title={t('removeAttachment')}
              aria-label={t('removeAttachment')}
              className="size-4 rounded-xs inline-flex items-center justify-center text-muted-foreground hover:text-foreground border-0 bg-transparent cursor-pointer ml-0.5"
            >
              <CloseIcon size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
