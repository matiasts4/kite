import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Copy,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Save,
  Send,
  Share2,
} from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import {
  docsFormatForKind,
  formatsForKind,
  rasterizeSvgToPngBase64,
  renderExportText,
  suggestedExportFileName,
  type ExportFormat,
} from '../../lib/surfaces/surfaceExport';
import { saveSurfaceExportFile, submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import type { SurfaceEventRecord, SurfaceKind, SurfaceSpec } from '../../lib/surfaces/types';
import { toast } from '../../lib/toast';
import { SurfaceKindIconView } from './surfaceIconMap';
import './surfaces.css';

export type SurfaceSendState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'sent' }
  | { status: 'error'; message: string };

export interface SurfaceCardFrameProps {
  id: string;
  threadId: string;
  kind: SurfaceKind;
  title: string;
  version: number;
  spec: SurfaceSpec;
  workspacePath?: string | null;
  metaText?: string;
  bodyVariant?: 'canvas' | 'panel';
  toolbarExtra?: React.ReactNode;
  pendingCount?: number;
  sendState?: SurfaceSendState;
  guideText?: string;
  onDiscard?: () => void;
  onSend?: (note?: string) => void;
  pinned?: boolean;
  expanded?: boolean;
  presentation?: 'inline' | 'expanded' | 'pinned';
  onTogglePin?: () => void;
  onToggleExpand?: () => void;
  footerOverride?: React.ReactNode;
  children: React.ReactNode;
}

const FORMAT_LABELS: Record<ExportFormat, string> = {
  mermaid: 'Mermaid (.mmd)',
  svg: 'SVG (.svg)',
  markdown: 'Markdown (.md)',
  csv: 'CSV (.csv)',
  png: 'PNG (.png)',
  json: 'JSON (.json)',
  html: 'HTML (.html)',
  patch: 'Patch (.patch)',
};

export const SurfaceCardFrame: React.FC<SurfaceCardFrameProps> = ({
  id,
  threadId,
  kind,
  title,
  version,
  spec,
  workspacePath,
  metaText,
  bodyVariant = 'panel',
  toolbarExtra,
  pendingCount = 0,
  sendState = { status: 'idle' },
  guideText,
  onDiscard,
  onSend,
  pinned = false,
  expanded = false,
  presentation = 'inline',
  onTogglePin,
  onToggleExpand,
  footerOverride,
  children,
}) => {
  const { t } = useMessages(surfacesMessages);
  const [exportOpen, setExportOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const exportWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportOpen) return undefined;
    const onPointerDown = (ev: MouseEvent) => {
      if (exportWrapRef.current && !exportWrapRef.current.contains(ev.target as Node)) {
        setExportOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setExportOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [exportOpen]);

  useEffect(() => {
    if (pendingCount === 0 && sendState.status === 'sent') {
      setNoteOpen(false);
      setNoteText('');
    }
  }, [pendingCount, sendState.status]);

  const formats = formatsForKind(kind);
  const docsFmt = docsFormatForKind(kind);

  const handleCopy = async (format: ExportFormat) => {
    setExportOpen(false);
    try {
      const rendered = renderExportText(kind, title, spec, format === 'png' ? 'svg' : format);
      if (format === 'png' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const b64 = await rasterizeSvgToPngBase64(rendered, 2);
        if (b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
          toast.success(t('copiedAs', { format: 'PNG' }));
          return;
        }
      }
      await navigator.clipboard.writeText(rendered);
      toast.success(t('copiedAs', { format: format.toUpperCase() }));
    } catch (err) {
      console.warn('[SurfaceCardFrame] Export copy failed:', err);
      toast.error(t('exportFailed'));
    }
  };

  const handleSave = async (format: ExportFormat) => {
    setExportOpen(false);
    try {
      const rendered = renderExportText(kind, title, spec, format === 'png' ? 'svg' : format);
      let content = rendered;
      let isBase64 = false;
      if (format === 'png') {
        const b64 = await rasterizeSvgToPngBase64(rendered, 2);
        if (b64) {
          content = b64;
          isBase64 = true;
        }
      }
      const suggestedName = suggestedExportFileName(title || id, format);
      const res = await saveSurfaceExportFile({
        workspacePath,
        suggestedName,
        content,
        isBase64,
      });
      toast.success(t('savedFile', { path: res.savedPath }));
    } catch (err) {
      console.warn('[SurfaceCardFrame] Export save failed:', err);
      toast.error(t('exportFailed'));
    }
  };

  const handleAddToDocs = async () => {
    setExportOpen(false);
    if (!docsFmt) return;
    try {
      const text = renderExportText(kind, title, spec, docsFmt);
      const fence =
        docsFmt === 'mermaid'
          ? 'mermaid'
          : docsFmt === 'csv'
            ? 'csv'
            : docsFmt === 'json'
              ? 'json'
              : docsFmt === 'html'
                ? 'html'
                : docsFmt === 'patch'
                  ? 'diff'
                  : '';
      await submitSurfaceEvent({
        threadId,
        id,
        baseVersion: version,
        kind: 'export_docs',
        summary: [`Add ${title} to docs as ${docsFmt}`],
        payload: { format: docsFmt.toUpperCase(), fence, text },
      });
      toast.success(t('sent'));
    } catch (err) {
      console.warn('[SurfaceCardFrame] Add to docs failed:', err);
      toast.error(t('exportFailed'));
    }
  };

  const cardClass =
    presentation === 'expanded'
      ? 'ks-card ks-card--expanded'
      : presentation === 'pinned'
        ? 'ks-card ks-card--pinned'
        : 'ks-card';

  const sending = sendState.status === 'sending';
  const sendError = sendState.status === 'error' ? sendState.message : null;

  return (
    <section
      className={cardClass}
      data-testid={`surface-card-${kind}`}
      data-surface-id={id}
      data-surface-kind={kind}
    >
      <header className="ks-header">
        <div className="ks-header__left">
          <span className="ks-header__icon">
            <SurfaceKindIconView kind={kind} size={14} />
          </span>
          <h4 className="ks-header__title" title={title}>
            {title}
          </h4>
          <span className="ks-version-chip" data-testid="surface-version-chip">
            v{version}
          </span>
          {metaText ? <span className="ks-header__meta">{metaText}</span> : null}
        </div>

        <div className="ks-header__actions">
          {toolbarExtra}
          {toolbarExtra ? <span className="ks-toolbar-sep" aria-hidden="true" /> : null}

          {onTogglePin ? (
            <button
              type="button"
              className={`ks-icon-btn${pinned ? ' ks-icon-btn--active' : ''}`}
              title={pinned ? t('unpin') : t('pin')}
              aria-label={pinned ? t('unpin') : t('pin')}
              data-testid="surface-pin-btn"
              onClick={onTogglePin}
            >
              {pinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
            </button>
          ) : null}

          {formats.length > 0 ? (
            <div className="ks-export-wrap" ref={exportWrapRef}>
              <button
                type="button"
                className={`ks-icon-btn${exportOpen ? ' ks-icon-btn--active' : ''}`}
                title={t('exportMenu')}
                aria-label={t('exportMenu')}
                aria-expanded={exportOpen}
                data-testid="surface-export-btn"
                onClick={() => setExportOpen((prev) => !prev)}
              >
                <Share2 size={13} aria-hidden="true" />
              </button>
              {exportOpen ? (
                <div className="ks-export-menu" role="menu" data-testid="surface-export-menu">
                  <div className="ks-export-menu__section">{t('exportCopy')}</div>
                  {formats.map((fmt) => (
                    <button
                      key={`copy-${fmt}`}
                      type="button"
                      role="menuitem"
                      className="ks-export-menu__item"
                      onClick={() => void handleCopy(fmt)}
                    >
                      <Copy size={12} aria-hidden="true" />
                      <span>{FORMAT_LABELS[fmt]}</span>
                    </button>
                  ))}
                  <div className="ks-export-menu__divider" />
                  <div className="ks-export-menu__section">{t('exportSave')}</div>
                  {formats.map((fmt) => (
                    <button
                      key={`save-${fmt}`}
                      type="button"
                      role="menuitem"
                      className="ks-export-menu__item"
                      onClick={() => void handleSave(fmt)}
                    >
                      <Save size={12} aria-hidden="true" />
                      <span>{FORMAT_LABELS[fmt]}</span>
                    </button>
                  ))}
                  {docsFmt ? (
                    <>
                      <div className="ks-export-menu__divider" />
                      <button
                        type="button"
                        role="menuitem"
                        className="ks-export-menu__item"
                        onClick={() => void handleAddToDocs()}
                      >
                        <BookOpen size={12} aria-hidden="true" />
                        <span>{t('exportAddToDocs')}</span>
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {onToggleExpand ? (
            <button
              type="button"
              className={`ks-icon-btn${expanded ? ' ks-icon-btn--active' : ''}`}
              title={expanded ? t('collapse') : t('expand')}
              aria-label={expanded ? t('collapse') : t('expand')}
              data-testid="surface-expand-btn"
              onClick={onToggleExpand}
            >
              {expanded ? (
                <Minimize2 size={13} aria-hidden="true" />
              ) : (
                <Maximize2 size={13} aria-hidden="true" />
              )}
            </button>
          ) : null}
        </div>
      </header>

      <div className={`ks-body ${bodyVariant === 'canvas' ? 'ks-body--canvas' : 'ks-body--panel'}`}>
        {children}
      </div>

      {footerOverride !== undefined ? (
        footerOverride
      ) : (
        <footer className="ks-footer" data-testid="surface-footer">
          {pendingCount > 0 && onSend ? (
            <>
              <span className="ks-changes-pill" data-testid="surface-pending-count">
                {pendingCount === 1
                  ? t('changeOne')
                  : t('changeMany', { count: pendingCount })}
              </span>
              {sendError ? (
                <span className="ks-footer__status ks-footer__status--err" title={sendError}>
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{sendError}</span>
                </span>
              ) : noteOpen ? (
                <input
                  type="text"
                  className="ks-footer__note-input"
                  value={noteText}
                  placeholder={t('addNotePlaceholder')}
                  onChange={(ev) => setNoteText(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' && !sending) {
                      onSend(noteText.trim() || undefined);
                    }
                  }}
                  autoFocus
                />
              ) : (
                <button
                  type="button"
                  className="ks-footer__note-trigger"
                  onClick={() => setNoteOpen(true)}
                >
                  {t('addNoteTrigger')}
                </button>
              )}
              {onDiscard ? (
                <button
                  type="button"
                  className="ks-btn"
                  disabled={sending}
                  data-testid="surface-discard-btn"
                  onClick={() => {
                    setNoteOpen(false);
                    setNoteText('');
                    onDiscard();
                  }}
                >
                  {t('discard')}
                </button>
              ) : null}
              <button
                type="button"
                className="ks-btn ks-btn--primary"
                disabled={sending}
                data-testid="surface-send-btn"
                onClick={() => onSend(noteText.trim() || undefined)}
              >
                {sending ? (
                  <Loader2 size={12} className="ks-spin" aria-hidden="true" />
                ) : sendError ? (
                  <RefreshCw size={12} aria-hidden="true" />
                ) : (
                  <Send size={12} aria-hidden="true" />
                )}
                <span>{sending ? t('sending') : sendError ? t('retry') : t('sendToAgent')}</span>
              </button>
            </>
          ) : sendState.status === 'sent' ? (
            <span className="ks-footer__status ks-footer__status--ok" data-testid="surface-sent-status">
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{t('sent')}</span>
            </span>
          ) : sendError ? (
            <span className="ks-footer__status ks-footer__status--err" title={sendError}>
              <AlertCircle size={13} aria-hidden="true" />
              <span>{sendError}</span>
            </span>
          ) : (
            <span className="ks-footer__guide">{guideText ?? t('guideInteractive')}</span>
          )}
        </footer>
      )}
    </section>
  );
};

export const DrawingSurfaceRow: React.FC<{ title: string; kind?: SurfaceKind }> = ({
  title,
  kind = 'diagram',
}) => {
  const { t } = useMessages(surfacesMessages);
  return (
    <div className="ks-lifecycle-row" data-testid="surface-drawing-row">
      <SurfaceKindIconView kind={kind} size={14} />
      <span className="ks-lifecycle-row__title">{title}</span>
      <span className="ks-lifecycle-row__note">{t('drawingSurface')}</span>
      <Loader2 size={13} className="ks-spin" aria-hidden="true" />
    </div>
  );
};

export const FailedSurfaceRow: React.FC<{ title: string; error: string; kind?: SurfaceKind }> = ({
  title,
  error,
  kind = 'diagram',
}) => {
  const { t } = useMessages(surfacesMessages);
  return (
    <div className="ks-lifecycle-row ks-lifecycle-row--error" data-testid="surface-failed-row">
      <div className="ks-lifecycle-row__top">
        <AlertCircle size={14} aria-hidden="true" />
        <SurfaceKindIconView kind={kind} size={14} />
        <span className="ks-lifecycle-row__title">{title}</span>
        <span className="ks-lifecycle-row__note">{t('failedSurface')}</span>
      </div>
      {error ? <pre className="ks-lifecycle-row__error-body">{error}</pre> : null}
    </div>
  );
};

export const SupersededSurfaceRow: React.FC<{
  title: string;
  version: number;
  closed?: boolean;
  kind?: SurfaceKind;
}> = ({ title, version, closed = false, kind = 'diagram' }) => {
  const { t } = useMessages(surfacesMessages);
  return (
    <div
      className="ks-lifecycle-row ks-lifecycle-row--muted"
      data-testid={closed ? 'surface-closed-row' : 'surface-superseded-row'}
    >
      <SurfaceKindIconView kind={kind} size={14} />
      <span className="ks-lifecycle-row__title">{title}</span>
      <span className="ks-lifecycle-row__note">
        {closed ? t('closedSurface') : t('updatedBelow', { version })}
      </span>
    </div>
  );
};

export const ExpandedSurfaceRow: React.FC<{
  title: string;
  kind?: SurfaceKind;
  onCollapse: () => void;
}> = ({ title, kind = 'diagram', onCollapse }) => {
  const { t } = useMessages(surfacesMessages);
  return (
    <div className="ks-lifecycle-row" data-testid="surface-expanded-row">
      <SurfaceKindIconView kind={kind} size={14} />
      <span className="ks-lifecycle-row__title">{title}</span>
      <span className="ks-lifecycle-row__note">{t('expandedInView')}</span>
      <button type="button" className="ks-btn" onClick={onCollapse}>
        <Minimize2 size={12} aria-hidden="true" />
        <span>{t('backHere')}</span>
      </button>
    </div>
  );
};

export const PinnedSurfaceRow: React.FC<{
  title: string;
  kind?: SurfaceKind;
  onUnpin: () => void;
}> = ({ title, kind = 'diagram', onUnpin }) => {
  const { t } = useMessages(surfacesMessages);
  return (
    <div className="ks-lifecycle-row" data-testid="surface-pinned-row">
      <Pin size={13} aria-hidden="true" />
      <SurfaceKindIconView kind={kind} size={14} />
      <span className="ks-lifecycle-row__title">{title}</span>
      <span className="ks-lifecycle-row__note">{t('pinnedInSidePanel')}</span>
      <button type="button" className="ks-btn" onClick={onUnpin} data-testid="surface-unpin-here-btn">
        <PinOff size={12} aria-hidden="true" />
        <span>{t('backHere')}</span>
      </button>
    </div>
  );
};

export const SurfaceEventCard: React.FC<{
  title: string;
  event: SurfaceEventRecord;
}> = ({ title, event }) => {
  const { t } = useMessages(surfacesMessages);
  const lines = event.summary
    .split(/\s*·\s*|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const shown = lines.slice(0, 5);
  const extra = Math.max(0, lines.length - shown.length);

  const heading =
    event.kind === 'export_docs'
      ? t('docsRequestPrefix', { title })
      : event.kind === 'review_decide'
        ? t('reviewedPrefix', { title })
        : t('editedPrefix', { title });

  return (
    <div className="ks-event-card" data-testid="surface-event-card">
      <div className="ks-lifecycle-row__top">
        {event.kind === 'export_docs' ? (
          <BookOpen size={13} aria-hidden="true" />
        ) : (
          <Pencil size={13} aria-hidden="true" />
        )}
        <span className="ks-lifecycle-row__title">{heading}</span>
        <span className="ks-version-chip">v{event.version}</span>
      </div>
      {shown.length > 0 ? (
        <ul className="ks-event-card__list">
          {shown.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
          {extra > 0 ? <li>{t('moreChanges', { count: extra })}</li> : null}
        </ul>
      ) : null}
      {event.note ? <p className="ks-event-card__quote">“{event.note}”</p> : null}
    </div>
  );
};
