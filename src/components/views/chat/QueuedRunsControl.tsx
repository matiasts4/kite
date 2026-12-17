import './styles/queued-runs.css';
import { queueVisibleRows } from './composerPrimaryAction';
import { ComposerSurface } from './composer/ComposerSurface';
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  FileCodeIcon,
  PencilIcon,
} from './ChatIcons';
import { AttachmentPreviewThumb } from './attachmentPreview';
import { formatBytes, type ChatAttachment } from './types';
import { useMessages } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

export interface QueuedRunRow {
  id: string;
  text: string;
  attachments?: ChatAttachment[];
  createdAtUnixMs?: number;
}

export function QueuedRunsControl({
  rows,
  expanded,
  editingId,
  onToggle,
  onSendNow,
  onEdit,
  onCancelEdit,
  onRemove,
}: {
  rows: QueuedRunRow[];
  expanded: boolean;
  editingId?: string | null;
  onToggle: () => void;
  onSendNow: (id: string) => void;
  onEdit: (id: string) => void;
  onCancelEdit?: () => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useMessages(chatViewCoreMessages);
  if (rows.length === 0) return null;
  const { visible, hidden } = queueVisibleRows(rows, expanded);
  const canToggle = hidden > 0 || (expanded && rows.length > 3);

  return (
    <ComposerSurface.TopStrip className="queued-runs" aria-label={t('queuedMessagesAria')}>
      <header className="queued-runs__header">
        <div className="queued-runs__heading">
          <ClockIcon size={12} className="queued-runs__lead-icon" />
          <span className="queued-runs__title">
            {t('queuedCountTitle', { count: rows.length })}
          </span>
        </div>
        {canToggle && (
          <button
            type="button"
            className="kite-composer-top-strip__btn queued-runs__toggle"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <ChevronDownIcon
              size={11}
              className={`kite-composer-top-strip__chevron${
                expanded ? ' kite-composer-top-strip__chevron--expanded' : ''
              }`}
            />
            <span>{hidden > 0 ? t('showNMore', { count: hidden }) : t('showLess')}</span>
          </button>
        )}
      </header>
      <ol className="queued-runs__list scroll-quiet">
        {visible.map((row, idx) => {
          const isEditing = editingId === row.id;
          const hasAttachments = Boolean(row.attachments && row.attachments.length > 0);
          return (
            <li
              key={row.id}
              data-editing={isEditing ? 'true' : undefined}
              className={`queued-runs__row${isEditing ? ' queued-runs__row--editing' : ''}${
                hasAttachments ? ' queued-runs__row--with-attachments' : ''
              }`}
            >
              {isEditing ? (
                <span className="queued-runs__editing-tag">{t('editing')}</span>
              ) : (
                <span className="queued-runs__index" aria-hidden="true">
                  {idx + 1}
                </span>
              )}
              <div className="queued-runs__main">
                {row.text ? (
                  <p className="queued-runs__text" title={row.text}>
                    {row.text}
                  </p>
                ) : hasAttachments ? (
                  <p className="queued-runs__text queued-runs__text--muted">
                    {t('attachedFiles')}
                  </p>
                ) : null}
                {hasAttachments && (
                  <div className="queued-runs__attachments">
                    {row.attachments!.map((att) => {
                      const name =
                        att.displayName || (att as { name?: string }).name || t('attachment');
                      const size = att.byteSize || (att as { sizeBytes?: number }).sizeBytes || 0;
                      return (
                        <span key={att.resourceId} className="queued-runs__attachment" title={name}>
                          <AttachmentPreviewThumb
                            attachment={att}
                            alt={name}
                            className="queued-runs__thumb"
                            fallback={<FileCodeIcon size={11} />}
                          />
                          <span className="queued-runs__attachment-name">{name}</span>
                          {size > 0 ? <small>{formatBytes(size)}</small> : null}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="queued-runs__actions">
                <button
                  type="button"
                  className="queued-runs__action queued-runs__action--send"
                  aria-label={t('sendNow')}
                  title={t('sendNow')}
                  onClick={() => onSendNow(row.id)}
                >
                  <ArrowUpIcon size={13} />
                </button>
                {isEditing && onCancelEdit ? (
                  <button
                    type="button"
                    className="queued-runs__action queued-runs__action--cancel"
                    title={t('cancelEditTitle')}
                    onClick={onCancelEdit}
                  >
                    {t('cancel')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="queued-runs__action"
                    aria-label={t('edit')}
                    title={t('editQueuedMessageTitle')}
                    onClick={() => onEdit(row.id)}
                  >
                    <PencilIcon size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="queued-runs__action queued-runs__action--danger"
                  aria-label={t('remove')}
                  title={t('removeQueuedMessageTitle')}
                  onClick={() => onRemove(row.id)}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </ComposerSurface.TopStrip>
  );
}
