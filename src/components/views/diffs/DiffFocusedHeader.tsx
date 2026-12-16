import React, { useRef, useState, useEffect } from 'react';
import type { GitFileChange } from '../files/gitTypes';
import { STATUS_LETTERS, splitPath } from '../files/gitTypes';
import { DiffFilePathCopyButton } from '../../diffs/DiffFilePathCopyButton';
import { DiffStatBadge } from '../../diffs/DiffStatBadge';
import {
  FileTextIcon,
  PlusIcon,
  MinusIcon,
  Undo2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDownIcon,
} from '../files/FileIcons';
import { useDiffsMenuPresence } from './diffsMotion';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

const STATUS_KEY_MAP: Record<string, keyof typeof filesDiffsMessages.en> = {
  modified: 'gitStatus_modified',
  added: 'gitStatus_added',
  deleted: 'gitStatus_deleted',
  renamed: 'gitStatus_renamed',
  untracked: 'gitStatus_untracked',
  conflicted: 'gitStatus_conflicted',
};

export interface DiffFocusedHeaderProps {
  activeSelectedFile: GitFileChange;
  displayedFiles: GitFileChange[];
  currentIndex: number;
  onPrevFile: () => void;
  onNextFile: () => void;
  onSelectDiffPath: (path: string) => void;
  activeStats: { additions: number; deletions: number };
  onOpenFileInEditor?: (filePath: string) => void;
  gitBusy: string | null;
  onToggleStage: (file: GitFileChange, staged: boolean) => void | Promise<void>;
  onDiscardChanges: (file: GitFileChange) => void | Promise<void>;
}

export const DiffFocusedHeader: React.FC<DiffFocusedHeaderProps> = ({
  activeSelectedFile,
  displayedFiles,
  currentIndex,
  onPrevFile,
  onNextFile,
  onSelectDiffPath,
  activeStats,
  onOpenFileInEditor,
  gitBusy,
  onToggleStage,
  onDiscardChanges,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState<boolean>(false);
  const quickJumpRef = useRef<HTMLDivElement>(null);
  const [quickJumpOpen, setQuickJumpOpen] = useState<boolean>(false);
  const quickJumpPresence = useDiffsMenuPresence(quickJumpOpen);
  const [quickJumpFilter, setQuickJumpFilter] = useState<string>('');

  useEffect(() => {
    if (!quickJumpOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (quickJumpRef.current && !quickJumpRef.current.contains(e.target as Node)) {
        setQuickJumpOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setQuickJumpOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [quickJumpOpen]);

  const quickJumpFilteredFiles = React.useMemo(() => {
    if (!quickJumpFilter.trim()) return displayedFiles;
    const q = quickJumpFilter.toLowerCase();
    return displayedFiles.filter((f) => f.path.toLowerCase().includes(q));
  }, [displayedFiles, quickJumpFilter]);

  const { name, directory } = splitPath(activeSelectedFile.path);
  const letter = (STATUS_LETTERS as Record<string, string>)[activeSelectedFile.status] || 'M';

  return (
    <>
      <header className="diff-focused-header">
        <div className="diff-focused-header-left">
          {/* File Stepper buttons for reviewing one-by-one */}
          {displayedFiles.length > 1 && (
            <div className="diff-stepper-group">
              <button
                type="button"
                className="diff-stepper-btn"
                disabled={currentIndex <= 0}
                onClick={onPrevFile}
                title={t('previousFileTitle')}
                aria-label={t('previousFileAria')}
              >
                <ChevronLeftIcon size={11} />
              </button>
              <button
                type="button"
                className="diff-stepper-btn"
                disabled={currentIndex >= displayedFiles.length - 1}
                onClick={onNextFile}
                title={t('nextFileTitle')}
                aria-label={t('nextFileAria')}
              >
                <ChevronRightIcon size={11} />
              </button>
            </div>
          )}

          <span
            className={`diff-status-pill ${activeSelectedFile.status}`}
            title={t('statusPillTitle', {
              status: STATUS_KEY_MAP[activeSelectedFile.status]
                ? t(STATUS_KEY_MAP[activeSelectedFile.status])
                : activeSelectedFile.status,
            })}
          >
            {letter}
          </span>

          <div className="diff-file-path" title={activeSelectedFile.path}>
            {directory ? (
              <span className="diff-file-dir" dir="rtl">
                <bdi dir="ltr">{directory}/</bdi>
              </span>
            ) : null}
            <span className="diff-file-name">{name}</span>
          </div>

          <DiffStatBadge additions={activeStats.additions} deletions={activeStats.deletions} />
        </div>

        <div className="diff-focused-header-right">
          {/* Sleek File Counter & Quick Jump Menu */}
          {displayedFiles.length > 1 && (
            <div className="diff-quick-jump-wrapper" ref={quickJumpRef}>
              <button
                type="button"
                className="diff-counter-pill"
                onClick={() => setQuickJumpOpen((v) => !v)}
                title={t('jumpToFile')}
                aria-label={t('openJumpToFileMenuAria')}
              >
                <span>
                  {currentIndex >= 0
                    ? t('fileIndexOfTotal', { current: currentIndex + 1, total: displayedFiles.length })
                    : t('filesCountMany', { count: displayedFiles.length })}
                </span>
                <ChevronDownIcon size={10} style={{ opacity: 0.6 }} />
              </button>

              {/* Hidden native select for test and screen reader compatibility */}
              {/* kite-design-ok: hidden native select required for test and screen-reader quick-jump compatibility expires=2027-06-01 */}
              <select
                className="diffs-stepper-file-selector"
                value={activeSelectedFile.path}
                onChange={(e) => onSelectDiffPath(e.target.value)}
                aria-label={t('jumpToFile')}
              >
                {displayedFiles.map((f, idx) => (
                  <option key={f.path} value={f.path}>
                    {idx + 1}. {f.path}
                  </option>
                ))}
              </select>

              {quickJumpPresence.mounted && (
                <div
                  className={`diff-quick-jump-popover${
                    quickJumpPresence.motionClass ? ` ${quickJumpPresence.motionClass}` : ''
                  }`}
                >
                  <input
                    type="text"
                    className="diff-quick-jump-search"
                    placeholder={t('searchChangedFilesPlaceholder')}
                    value={quickJumpFilter}
                    onChange={(e) => setQuickJumpFilter(e.target.value)}
                    autoFocus
                  />
                  <ul className="diff-quick-jump-list scroll-quiet">
                    {quickJumpFilteredFiles.map((f) => {
                      const { name: fName, directory: fDir } = splitPath(f.path);
                      const fLetter = (STATUS_LETTERS as Record<string, string>)[f.status] || 'M';
                      const isCur = f.path === activeSelectedFile.path;
                      return (
                        <li key={f.path}>
                          <button
                            type="button"
                            className={`diff-quick-jump-item ${isCur ? 'active' : ''}`}
                            onClick={() => {
                              onSelectDiffPath(f.path);
                              setQuickJumpOpen(false);
                              setQuickJumpFilter('');
                            }}
                          >
                            <span
                              className={`diff-status-pill ${f.status}`}
                              style={{ width: 14, height: 14, fontSize: 8 }}
                            >
                              {fLetter}
                            </span>
                            <span className="diff-quick-jump-path">
                              {fDir && <span className="diff-quick-jump-dir">{fDir}/</span>}
                              <span className="diff-quick-jump-name">{fName}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}

          <DiffFilePathCopyButton path={activeSelectedFile.path} className="diff-card-btn" />

          {activeSelectedFile.status !== 'deleted' && onOpenFileInEditor && (
            <button
              type="button"
              className="diff-card-btn"
              onClick={() => onOpenFileInEditor(activeSelectedFile.path)}
              title={t('openFileInEditor')}
              aria-label={t('openFileInEditor')}
            >
              <FileTextIcon size={12} />
            </button>
          )}

          {activeSelectedFile.status !== 'untracked' && (
            <button
              type="button"
              className="diff-card-btn danger"
              disabled={gitBusy !== null}
              onClick={() => setShowDiscardConfirm(true)}
              title={t('discardChangesTitle')}
              aria-label={t('discardChangesTitle')}
            >
              <Undo2Icon size={12} />
            </button>
          )}

          <button
            type="button"
            className="diff-card-btn"
            disabled={gitBusy !== null}
            onClick={() => void onToggleStage(activeSelectedFile, activeSelectedFile.staged)}
            title={activeSelectedFile.staged ? t('unstageFile') : t('stageFile')}
            aria-label={activeSelectedFile.staged ? t('unstageFile') : t('stageFile')}
          >
            {activeSelectedFile.staged ? <MinusIcon size={12} /> : <PlusIcon size={12} />}
          </button>
        </div>
      </header>

      {/* Discard Confirmation Inline Alert */}
      {showDiscardConfirm && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 12px',
            background: 'var(--danger-fill, rgba(244, 63, 94, 0.12))',
            borderBottom: '1px solid color-mix(in srgb, var(--status-failed) 28%, transparent)',
            fontSize: '11.5px',
            color: 'var(--danger-ink, var(--status-failed))',
          }}
        >
          <span>
            {t('discardChangesPrefix')} <strong>{name}</strong>
            {t('discardEditsLostSuffix')}
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="diffs-text-btn"
              onClick={() => setShowDiscardConfirm(false)}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className="diffs-text-btn"
              style={{ color: 'var(--status-failed)', fontWeight: 600 }}
              onClick={() => {
                setShowDiscardConfirm(false);
                void onDiscardChanges(activeSelectedFile);
              }}
            >
              {t('confirmDiscardBtn')}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
