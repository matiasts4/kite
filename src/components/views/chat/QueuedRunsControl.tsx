import { useState } from 'react';
import './styles/queued-runs.css';
import { queueVisibleRows } from './composerPrimaryAction';
import {
  ArrowRightIcon,
  ChevronDownIcon,
  FileCodeIcon,
  PencilIcon,
  TrashIcon,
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
  isCompacting = false,
  onToggle,
  onSendNow,
  onEdit,
  onCancelEdit,
  onRemove,
}: {
  rows: QueuedRunRow[];
  expanded: boolean;
  editingId?: string | null;
  isCompacting?: boolean;
  onToggle: () => void;
  onSendNow: (id: string) => void;
  onEdit: (id: string) => void;
  onCancelEdit?: () => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useMessages(chatViewCoreMessages);
  const [collapsed, setCollapsed] = useState(false);

  if (rows.length === 0) return null;
  const { visible, hidden } = queueVisibleRows(rows, expanded);
  const canToggleOverflow = hidden > 0 || (expanded && rows.length > 3);

  return (
    <section
      data-slot="queued-runs-card"
      data-compacting={isCompacting ? 'true' : undefined}
      className={`queued-runs${collapsed ? ' queued-runs--collapsed' : ''}`}
      aria-label={t('queuedMessagesAria')}
    >
      <header className="queued-runs__header">
        <div className="queued-runs__heading">
          <span className="queued-runs__title">{t('queuedMessagesTitle')}</span>
          <span className="queued-runs__count">{rows.length}</span>
          <span className="queued-runs__subtitle">
            {isCompacting
              ? t('queuedWaitingForCompactionSubtitle')
              : t('queuedSendsAfterSubtitle')}
          </span>
        </div>
        <div className="queued-runs__header-controls">
          {!collapsed && canToggleOverflow && (
            <button
              type="button"
              className="queued-runs__more-btn"
              aria-expanded={expanded}
              onClick={onToggle}
            >
              {hidden > 0 ? t('showNMore', { count: hidden }) : t('showLess')}
            </button>
          )}
          <button
            type="button"
            className="queued-runs__collapse-btn"
            aria-expanded={!collapsed}
            aria-label={collapsed ? t('expand') : t('collapse')}
            title={collapsed ? t('expand') : t('collapse')}
            onClick={() => setCollapsed((v) => !v)}
          >
            <ChevronDownIcon
              size={11}
              strokeWidth={1.75}
              className={`queued-runs__chevron${collapsed ? ' queued-runs__chevron--collapsed' : ''}`}
            />
          </button>
        </div>
      </header>
      {!collapsed && (
        <ul className="queued-runs__list scroll-quiet">
          {visible.map((row) => {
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
                <div className="queued-runs__main">
                  <div className="queued-runs__text-line">
                    {row.text ? (
                      <p className="queued-runs__text" title={row.text}>
                        {row.text}
                      </p>
                    ) : hasAttachments ? (
                      <p className="queued-runs__text queued-runs__text--muted">
                        {t('attachedFiles')}
                      </p>
                    ) : null}
                    {isEditing && <span className="queued-runs__editing-tag">{t('editing')}</span>}
                  </div>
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
                  {!isCompacting && (
                    <button
                      type="button"
                      className="queued-runs__action queued-runs__action--send"
                      aria-label={t('sendNow')}
                      title={t('sendNow')}
                      onClick={() => onSendNow(row.id)}
                    >
                      <ArrowRightIcon size={12} strokeWidth={1.7} />
                    </button>
                  )}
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
                      <PencilIcon size={11} strokeWidth={1.7} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="queued-runs__action queued-runs__action--danger"
                    aria-label={t('remove')}
                    title={t('removeQueuedMessageTitle')}
                    onClick={() => onRemove(row.id)}
                  >
                    <TrashIcon size={11} strokeWidth={1.7} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
