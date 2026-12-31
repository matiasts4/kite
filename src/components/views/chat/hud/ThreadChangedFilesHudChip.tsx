import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { DiffStatLabel, formatDisplayPath, type ChangedFile } from '../ChangedFilesCard';
import { FileCodeIcon } from '../ChatIcons';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';
import './thread-hud-changes.css';

export interface ThreadChangedFilesHudChipProps {
  threadId: string;
  files: ChangedFile[];
  workspaceName?: string | null;
  onOpenTurnDiff?: () => void;
  onOpenFile?: (path: string) => void;
  onOpenChange?: (open: boolean) => void;
}

const DOCKED_HUD_MIN_WIDTH_PX = 880;
const AUTO_COLLAPSE_WIDTH_PX = 420;
const MIN_POPOVER_HEIGHT_PX = 96;
const MAX_OVERLAY_POPOVER_HEIGHT_PX = 240;
const MAX_DOCKED_BODY_HEIGHT_PX = 240;

export const ThreadChangedFilesHudChip: React.FC<ThreadChangedFilesHudChipProps> = ({
  threadId,
  files,
  workspaceName,
  onOpenTurnDiff,
  onOpenFile,
  onOpenChange,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [isDocked, setIsDocked] = useState(false);
  const [open, setOpen] = useState(false);
  const [popoverMaxHeight, setPopoverMaxHeight] = useState<number>(MAX_OVERLAY_POPOVER_HEIGHT_PX);
  const rootRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const lastWidthRef = useRef<number | null>(null);
  const popoverId = useId();

  const totals = useMemo(
    () =>
      files.reduce(
        (sum, file) => ({
          additions: sum.additions + file.additions,
          deletions: sum.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  const formattedFiles = useMemo(
    () =>
      files.map((file) => {
        const display = formatDisplayPath(file.path, workspaceName);
        const normalized = display.replace(/\\/g, '/');
        const slashIdx = normalized.lastIndexOf('/');
        return {
          file,
          dir: slashIdx >= 0 ? normalized.slice(0, slashIdx) : '',
          name: slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized,
        };
      }),
    [files, workspaceName],
  );

  const computeAvailableHeight = useCallback((dockedMode: boolean) => {
    const rootEl = rootRef.current;
    const bodyEl = rootEl?.closest('.chat-thread-layout__body') as HTMLElement | null;
    const maxCap = dockedMode ? MAX_DOCKED_BODY_HEIGHT_PX : MAX_OVERLAY_POPOVER_HEIGHT_PX;
    if (!rootEl || !bodyEl) {
      setPopoverMaxHeight(maxCap);
      return;
    }
    const bodyRect = bodyEl.getBoundingClientRect();
    const triggerRect = (triggerRef.current ?? rootEl).getBoundingClientRect();
    if (dockedMode) {
      const available = Math.floor(bodyRect.height * 0.36);
      const clamped = Math.max(MIN_POPOVER_HEIGHT_PX, Math.min(maxCap, available));
      setPopoverMaxHeight(Number.isFinite(clamped) && bodyRect.height > 0 ? clamped : maxCap);
      return;
    }
    const offsetBelowTrigger = Math.max(0, triggerRect.bottom - bodyRect.top);
    const available = Math.floor(bodyRect.height - offsetBelowTrigger - 16);
    const clamped = Math.max(MIN_POPOVER_HEIGHT_PX, Math.min(maxCap, available));
    setPopoverMaxHeight(Number.isFinite(clamped) && bodyRect.height > 0 ? clamped : maxCap);
  }, []);

  const syncLayoutForWidth = useCallback(
    (nextWidth: number) => {
      const prevWidth = lastWidthRef.current;
      lastWidthRef.current = nextWidth;
      const nextDocked = nextWidth >= DOCKED_HUD_MIN_WIDTH_PX;
      setIsDocked(nextDocked);

      if (!nextDocked) {
        const leftDocked = prevWidth !== null && prevWidth >= DOCKED_HUD_MIN_WIDTH_PX;
        const shrankNarrow =
          prevWidth !== null &&
          prevWidth > AUTO_COLLAPSE_WIDTH_PX &&
          nextWidth > 0 &&
          nextWidth <= AUTO_COLLAPSE_WIDTH_PX;
        if (leftDocked || shrankNarrow) {
          setOpen(false);
        }
      }
      computeAvailableHeight(nextDocked);
    },
    [computeAvailableHeight],
  );

  // Reset collapsed state cleanly on thread switch.
  useEffect(() => {
    const bodyEl = rootRef.current?.closest('.chat-thread-layout__body') as HTMLElement | null;
    const width = bodyEl?.clientWidth ?? 0;
    lastWidthRef.current = width;
    const docked = width >= DOCKED_HUD_MIN_WIDTH_PX;
    setIsDocked(docked);
    setOpen(false);
    computeAvailableHeight(docked);
  }, [threadId, computeAvailableHeight]);

  useEffect(() => {
    const bodyEl = rootRef.current?.closest('.chat-thread-layout__body') as HTMLElement | null;
    if (!bodyEl || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      syncLayoutForWidth(entry.contentRect.width);
    });
    observer.observe(bodyEl);
    return () => observer.disconnect();
  }, [syncLayoutForWidth]);

  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const bodyEl = rootRef.current?.closest('.chat-thread-layout__body') as HTMLElement | null;
    if (bodyEl && bodyEl.clientWidth > 0 && (lastWidthRef.current === null || lastWidthRef.current === 0)) {
      lastWidthRef.current = bodyEl.clientWidth;
    }
    computeAvailableHeight(isDocked);
  }, [open, isDocked, computeAvailableHeight]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (isDocked) return;
      const target = event.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (isDocked && rootRef.current && !rootRef.current.contains(document.activeElement)) {
        return;
      }
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, isDocked]);

  if (files.length === 0) return null;

  const fullLabel =
    files.length === 1
      ? t('changedFilesOne')
      : t('changedFilesMany', { count: files.length });

  const shortLabel =
    files.length === 1
      ? t('changedFilesShortOne')
      : t('changedFilesShortMany', { count: files.length });

  const popoverStyle = {
    '--thread-hud-changes-max-h': `${popoverMaxHeight}px`,
  } as React.CSSProperties;

  return (
    <section
      ref={rootRef}
      className={`thread-hud-changes${open ? ' thread-hud-changes--open' : ''}${
        isDocked ? ' thread-hud-changes--docked' : ''
      }`}
      data-testid="thread-hud-changes"
      data-open={open ? 'true' : 'false'}
      data-layout={isDocked ? 'docked' : 'compact'}
      aria-label={fullLabel}
    >
      <div className="thread-hud-changes__bar">
        <button
          ref={triggerRef}
          type="button"
          className="thread-hud-changes__trigger"
          data-testid="thread-hud-changes-trigger"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          aria-label={open ? t('collapseChangedFilesAria') : t('expandChangedFilesAria')}
          title={`${fullLabel} · +${totals.additions} -${totals.deletions}`}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className="thread-hud-changes__glyph" aria-hidden="true">
            <FileCodeIcon size={13} />
          </span>
          <span className="thread-hud-changes__title" data-testid="thread-hud-changes-title">
            <span className="thread-hud-changes__title-full">{shortLabel}</span>
            <span className="thread-hud-changes__title-num" aria-hidden="true">
              {files.length}
            </span>
          </span>
          <DiffStatLabel additions={totals.additions} deletions={totals.deletions} />
          <ChevronDown
            size={12}
            strokeWidth={2}
            className={`thread-hud-changes__chevron${
              open ? ' thread-hud-changes__chevron--open' : ''
            }`}
            aria-hidden="true"
          />
        </button>
        {onOpenTurnDiff ? (
          <button
            type="button"
            className="thread-hud-changes__open-diff"
            data-testid="thread-hud-changes-open-diff"
            aria-label={t('openDiff')}
            title={t('openDiff')}
            onClick={onOpenTurnDiff}
          >
            <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {open ? (
        <div
          id={popoverId}
          className="thread-hud-changes__popover"
          data-testid="thread-hud-changes-popover"
          role={isDocked ? 'region' : 'dialog'}
          aria-label={fullLabel}
          style={popoverStyle}
        >
          <ul className="thread-hud-changes__list scroll-quiet">
            {formattedFiles.map(({ file, dir, name }) => (
              <li key={file.path} className="thread-hud-changes__item">
                <button
                  type="button"
                  className="thread-hud-changes__file-btn"
                  onClick={() => onOpenFile?.(file.path)}
                  title={file.path}
                >
                  <FileCodeIcon size={12} className="thread-hud-changes__file-icon" />
                  <span className="thread-hud-changes__file-path">
                    {dir ? (
                      <span className="thread-hud-changes__file-dir">
                        <bdi>{dir}/</bdi>
                      </span>
                    ) : null}
                    <span className="thread-hud-changes__file-name">{name}</span>
                  </span>
                  <DiffStatLabel additions={file.additions} deletions={file.deletions} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
};
