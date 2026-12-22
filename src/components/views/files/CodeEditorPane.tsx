import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FilesEntry } from '../../../types';
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileTextIcon,
  FolderSearchIcon,
  LayersIcon,
  ListTreeIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RotateCcwIcon,
  SaveIcon,
  TrashIcon,
  getFileIcon,
} from './FileIcons';
import { FilesBreadcrumbs } from './FilesBreadcrumbs';
import { HtmlPreviewPane } from './HtmlPreviewPane';
import { MarkdownPreviewPane } from './MarkdownPreviewPane';
import { getHtmlOpenTarget, isHtmlFilePath } from '../../../lib/htmlPreviewPreference';
import {
  MediaPreviewPane,
  MediaSourceInfo,
  MediaTelemetry,
  formatByteSize,
  formatDuration,
  formatMediaFormatLabel,
} from './MediaPreviewPane';
import { VirtualizedCodeViewer } from './VirtualizedCodeViewer';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

export function getRevealTitle(locale?: AppLocale): string {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/Macintosh|Mac OS X/i.test(ua)) {
      return translate(filesDiffsMessages, 'revealInFinder', undefined, locale);
    }
    if (/Linux/i.test(ua)) {
      return translate(filesDiffsMessages, 'openInFileManager', undefined, locale);
    }
  }
  return translate(filesDiffsMessages, 'revealInFileExplorer', undefined, locale);
}

export interface OpenFileTab {
  entryId: string;
  name: string;
  relativePath: string;
  revision: string;
  draftText: string;
  initialText: string;
  encoding?: string;
  lineEnding?: string;
  byteSize?: number;
  previewData?: { mime: string; base64: string; byteSize?: number } | null;
  mediaInfo?: MediaSourceInfo | null;
  isPreview?: boolean;
  isUnsupportedBinary?: boolean;
}

export interface CodeEditorPaneProps {
  openFiles: OpenFileTab[];
  activeFileId: string | null;
  activeTab: OpenFileTab | null;
  isModified: boolean;
  isSaving: boolean;
  autoSave: boolean;
  isEditMode: boolean;
  fileError: string | null;
  loadingContent: boolean;
  targetLine?: number | null;
  workspaceId?: string | null;
  workspaceName?: string;
  rootEntry?: FilesEntry | null;
  activeFolderPath?: string;
  pathToEntryId?: Map<string, string>;
  expandedFolders?: Set<string>;
  canDeleteActive?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  backLabel?: string | null;
  forwardLabel?: string | null;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onSave: () => void;
  onToggleAutoSave: (val: boolean) => void;
  onToggleEditMode: () => void;
  onDiscardAndReload: () => void;
  onReloadFromDisk: () => void;
  onDraftChange: (text: string) => void;
  onNavigateInternalFile?: (path: string) => void;
  onRevealInExplorer?: (relativePath: string) => void;
  onOpenInDefaultApp?: (relativePath: string) => void;
  onDeleteEntry?: (entryId: string, relativePath: string, name: string) => Promise<void> | void;
  onSetActiveFolderPath?: (path: string) => void;
  onToggleFolder?: (folderEntryId: string, folderRelativePath: string) => void;
}

function resolveTabMedia(tab: OpenFileTab | null): MediaSourceInfo | null {
  if (!tab) return null;
  if (tab.mediaInfo) return tab.mediaInfo;
  if (tab.previewData) {
    const mime = tab.previewData.mime;
    const kind = mime.startsWith('image/')
      ? 'image'
      : mime === 'application/pdf'
      ? 'pdf'
      : mime.startsWith('video/')
      ? 'video'
      : mime.startsWith('audio/')
      ? 'audio'
      : null;
    if (kind) {
      return {
        kind,
        mime,
        src: `data:${mime};base64,${tab.previewData.base64}`,
        byteSize: tab.previewData.byteSize ?? tab.byteSize,
      };
    }
  }
  return null;
}

function countTextLines(text: string): number {
  if (!text) return 1;
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

const CodeEditorPaneInner: React.FC<CodeEditorPaneProps> = ({
  openFiles,
  activeFileId,
  activeTab,
  isModified,
  isSaving,
  autoSave,
  isEditMode,
  fileError,
  loadingContent,
  targetLine,
  workspaceId,
  workspaceName,
  rootEntry,
  activeFolderPath = '',
  pathToEntryId,
  expandedFolders,
  canDeleteActive = true,
  canGoBack = false,
  canGoForward = false,
  backLabel = null,
  forwardLabel = null,
  onGoBack,
  onGoForward,
  onSelectTab,
  onCloseTab,
  onSave,
  onToggleAutoSave,
  onToggleEditMode,
  onDiscardAndReload,
  onReloadFromDisk,
  onDraftChange,
  onNavigateInternalFile,
  onRevealInExplorer,
  onOpenInDefaultApp,
  onDeleteEntry,
  onSetActiveFolderPath,
  onToggleFolder,
}) => {
  const { locale, t } = useMessages(filesDiffsMessages);
  const gutterRef = useRef<HTMLPreElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isMarkdown = Boolean(
    activeTab && !activeTab.mediaInfo && !activeTab.previewData && !activeTab.isUnsupportedBinary &&
      /\.(md|mdx|markdown)$/i.test(activeTab.name)
  );
  const isHtml = Boolean(
    activeTab && !activeTab.mediaInfo && !activeTab.previewData && !activeTab.isUnsupportedBinary &&
      isHtmlFilePath(activeTab.name)
  );
  const hasRichPreview = isMarkdown || isHtml;

  const [mdViewMode, setMdViewMode] = useState<'preview' | 'code'>('preview');
  const [showOutline, setShowOutline] = useState<boolean>(false);
  const [tabsMenuOpen, setTabsMenuOpen] = useState<boolean>(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState<boolean>(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [copiedPath, setCopiedPath] = useState<boolean>(false);
  const [mediaTelemetry, setMediaTelemetry] = useState<MediaTelemetry>({});

  const activeMedia = useMemo(() => resolveTabMedia(activeTab), [activeTab]);
  const isTextFile = Boolean(activeTab && !activeMedia && !activeTab.isUnsupportedBinary);
  const lineCount = useMemo(
    () => (isTextFile && activeTab ? countTextLines(activeTab.draftText) : 0),
    [isTextFile, activeTab?.draftText]
  );
  const revealTitle = getRevealTitle(locale);
  const handleToggleOutline = useCallback(() => {
    setShowOutline((prev) => !prev);
  }, []);

  useEffect(() => {
    setConfirmDeleteOpen(false);
    setTabsMenuOpen(false);
    setMoreMenuOpen(false);
    setMediaTelemetry({});
  }, [activeTab?.entryId]);

  useEffect(() => {
    if (hasRichPreview) {
      if (targetLine && targetLine > 0) {
        setMdViewMode('code');
      } else if (isHtml) {
        setMdViewMode(getHtmlOpenTarget() === 'code' ? 'code' : 'preview');
      } else {
        setMdViewMode('preview');
      }
    }
  }, [targetLine, activeTab?.entryId, hasRichPreview, isHtml]);

  useEffect(() => {
    if (!tabsMenuOpen && !moreMenuOpen && !confirmDeleteOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTabsMenuOpen(false);
        setMoreMenuOpen(false);
        setConfirmDeleteOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tabsMenuOpen, moreMenuOpen, confirmDeleteOpen]);

  const handleTextareaScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const handleCopyPath = () => {
    if (!activeTab) return;
    void navigator.clipboard?.writeText(activeTab.relativePath).catch((err) => {
      console.warn('[CodeEditorPane] Clipboard copy failed:', err);
    });
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1500);
  };

  const handleConfirmDelete = async () => {
    if (!activeTab || !onDeleteEntry || isDeleting) return;
    setIsDeleting(true);
    try {
      await onDeleteEntry(activeTab.entryId, activeTab.relativePath, activeTab.name);
      setConfirmDeleteOpen(false);
    } finally {
      setIsDeleting(false);
    }
  };

  const hasNavControls = Boolean(onGoBack || onGoForward);
  const navHistoryControls = hasNavControls ? (
    <div className="files-nav-history" role="group" aria-label={t('fileHistoryNavAria')}>
      <button
        type="button"
        className="files-nav-history-btn"
        aria-label={t('back')}
        disabled={!canGoBack}
        onClick={onGoBack}
        title={backLabel ? t('backToTitle', { name: backLabel }) : t('backTitle')}
      >
        <ChevronLeftIcon size={13} />
      </button>
      <button
        type="button"
        className="files-nav-history-btn"
        aria-label={t('forward')}
        disabled={!canGoForward}
        onClick={onGoForward}
        title={forwardLabel ? t('forwardToTitle', { name: forwardLabel }) : t('forwardTitle')}
      >
        <ChevronRightIcon size={13} />
      </button>
    </div>
  ) : null;

  if (!activeTab) {
    return (
      <div className="files-editor">
        {(workspaceName || rootEntry || hasNavControls) && (
          <div className="files-editor-header-shell">
            <div className="files-editor-toolbar files-editor-header" data-testid="files-unified-header">
              <div className="files-header-left">
                {navHistoryControls}
                <FilesBreadcrumbs
                  inline
                  workspaceName={workspaceName}
                  rootEntry={rootEntry}
                  activeTab={null}
                  activeFolderPath={activeFolderPath}
                  pathToEntryId={pathToEntryId}
                  expandedFolders={expandedFolders}
                  onSetActiveFolderPath={onSetActiveFolderPath}
                  onToggleFolder={onToggleFolder}
                />
              </div>
            </div>
          </div>
        )}
        {loadingContent && (
          <div
            className="files-loading-bar"
            data-testid="files-loading-bar"
            role="progressbar"
            aria-label={t('readingEllipsis')}
          />
        )}
        <div className="files-empty-state">
          <FileTextIcon size={36} className="files-empty-icon" />
          {fileError ? (
            <div className="files-empty-error">{fileError}</div>
          ) : (
            <span>{t('selectFileToViewOrEdit')}</span>
          )}
        </div>
      </div>
    );
  }

  const sizeLabel = formatByteSize(activeMedia?.byteSize ?? activeTab.byteSize);
  const resLabel =
    mediaTelemetry.width && mediaTelemetry.height
      ? `${mediaTelemetry.width}×${mediaTelemetry.height}`
      : '';
  const durLabel = formatDuration(mediaTelemetry.duration);

  const lineCountLabel =
    lineCount === 1 ? t('lineCountOne') : t('lineCountMany', { count: lineCount });

  const headerMetaText = (() => {
    if (activeMedia) {
      const fmt = formatMediaFormatLabel(activeTab.name, activeMedia.mime, activeMedia.kind);
      const parts = [fmt];
      if (resLabel) parts.push(resLabel);
      if (durLabel) parts.push(durLabel);
      if (!resLabel && !durLabel && sizeLabel) parts.push(sizeLabel);
      return parts.join(' · ');
    }
    if (activeTab.isUnsupportedBinary) {
      return sizeLabel ? t('binaryWithSize', { size: sizeLabel }) : t('binaryMediaLabel');
    }
    if (hasRichPreview) {
      return `${mdViewMode === 'preview' ? t('previewLabel') : t('sourceLabel')} · ${lineCountLabel}`;
    }
    return lineCountLabel;
  })();

  const footerMetaText = (() => {
    if (activeMedia) {
      const fmt = formatMediaFormatLabel(activeTab.name, activeMedia.mime, activeMedia.kind);
      return [fmt, resLabel, durLabel, sizeLabel].filter(Boolean).join(' · ');
    }
    if (activeTab.isUnsupportedBinary) {
      return [t('binaryMediaLabel'), sizeLabel].filter(Boolean).join(' · ');
    }
    return [
      lineCountLabel,
      activeTab.encoding ? activeTab.encoding.toUpperCase() : 'UTF-8',
      (activeTab.lineEnding || 'LF').toUpperCase(),
    ].join(' · ');
  })();

  return (
    <div className="files-editor">
      {/* Unified Single-Row Header (Breadcrumbs + Metadata + Open Tabs Switcher + Actions) */}
      <div className="files-editor-header-shell">
        <div
          className={`files-editor-toolbar files-editor-header${
            isMarkdown ? ' files-editor-header--markdown' : ''
          }`}
          data-testid="files-unified-header"
        >
        {!isEditMode || !isTextFile ? (
          <>
            <div className="files-header-left">
              {navHistoryControls}
              {openFiles.length > 1 && (
                <div className="files-open-tabs-wrap">
                  <button
                    type="button"
                    className={`files-toolbar-btn files-open-tabs-btn${tabsMenuOpen ? ' active' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={tabsMenuOpen}
                    aria-label={t('openFilesCountAria', { count: openFiles.length })}
                    title={t('switchOpenFileTitle')}
                    onClick={() => setTabsMenuOpen((prev) => !prev)}
                  >
                    <LayersIcon size={12} />
                    <span>{openFiles.length}</span>
                    <ChevronDownIcon size={10} className="files-open-tabs-chevron" />
                  </button>
                  {tabsMenuOpen && (
                    <>
                      <div
                        className="files-popover-backdrop"
                        onClick={() => setTabsMenuOpen(false)}
                      />
                      <div
                        role="menu"
                        aria-label={t('openFilesMenuAria')}
                        className="ui-menu files-open-tabs-menu"
                      >
                        <div className="ui-menu__header files-open-tabs-menu-header">
                          {t('openFilesMenuHeader', { count: openFiles.length })}
                        </div>
                        <div className="files-open-tabs-list">
                          {openFiles.map((tab) => {
                            const tabActive = tab.entryId === activeFileId;
                            const tabDirty = tab.draftText !== tab.initialText;
                            return (
                              <div
                                key={tab.entryId}
                                className={`files-open-tab-row${tabActive ? ' active' : ''}`}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="files-open-tab-select"
                                  onClick={() => {
                                    setTabsMenuOpen(false);
                                    onSelectTab(tab.entryId);
                                  }}
                                  title={tab.relativePath}
                                >
                                  <span className="files-open-tab-icon" aria-hidden="true">
                                    {getFileIcon(tab.name, 13)}
                                  </span>
                                  <span className="files-open-tab-name">{tab.name}</span>
                                  {tabDirty && (
                                    <span className="files-tab-dot" title={t('modifiedTitle')} />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="files-tab-close"
                                  aria-label={t('closeNamedFile', { name: tab.name })}
                                  title={t('closeNamedFile', { name: tab.name })}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onCloseTab(tab.entryId);
                                    if (openFiles.length <= 2) {
                                      setTabsMenuOpen(false);
                                    }
                                  }}
                                >
                                  <CloseIcon size={10} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              <FilesBreadcrumbs
                inline
                workspaceName={workspaceName}
                rootEntry={rootEntry}
                activeTab={activeTab}
                activeFolderPath={activeFolderPath}
                pathToEntryId={pathToEntryId}
                expandedFolders={expandedFolders}
                isModified={isModified}
                onSelectActiveFile={onSelectTab}
                onSetActiveFolderPath={onSetActiveFolderPath}
                onToggleFolder={onToggleFolder}
              />

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(activeTab.entryId);
                }}
                className="files-tab-close"
                aria-label={t('closeNamedFile', { name: activeTab.name })}
                title={t('closeNamedFile', { name: activeTab.name })}
              >
                <CloseIcon size={10} />
              </button>

              <span className="files-doc-status files-header-meta" data-testid="files-header-meta">
                {headerMetaText}
              </span>
            </div>

            <div className="files-header-actions">
              {hasRichPreview && (
                <div className="files-segmented" role="group" aria-label={t('markdownViewModeAria')}>
                  <button
                    type="button"
                    onClick={() => setMdViewMode('preview')}
                    className={`files-segmented-btn${mdViewMode === 'preview' ? ' active' : ''}`}
                    title={isHtml ? 'View rendered HTML' : t('viewFormattedMarkdown')}
                    aria-label={t('renderedLabel')}
                    aria-pressed={mdViewMode === 'preview'}
                    data-testid="files-view-mode-preview"
                  >
                    <EyeIcon size={12} />
                    <span className="files-segmented-label">{t('renderedLabel')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMdViewMode('code')}
                    className={`files-segmented-btn${mdViewMode === 'code' ? ' active' : ''}`}
                    title={isHtml ? 'View raw HTML' : t('viewRawMarkdown')}
                    aria-label={t('sourceLabel')}
                    aria-pressed={mdViewMode === 'code'}
                    data-testid="files-view-mode-code"
                  >
                    <CodeIcon size={12} />
                    <span className="files-segmented-label">{t('sourceLabel')}</span>
                  </button>
                </div>
              )}

              {isMarkdown && mdViewMode === 'preview' && (
                <button
                  type="button"
                  onClick={() => setShowOutline((prev) => !prev)}
                  className={`files-toolbar-btn files-toolbar-btn--ghost files-md-overflowable${showOutline ? ' files-toolbar-btn--active' : ''}`}
                  title={showOutline ? t('hideDocumentOutline') : t('showDocumentOutline')}
                  aria-pressed={showOutline}
                >
                  <ListTreeIcon size={12} />
                  <span className="files-btn-label">{t('outlineLabel')}</span>
                </button>
              )}

              {isTextFile && (
                <button
                  type="button"
                  onClick={onToggleEditMode}
                  className="files-toolbar-btn files-toolbar-btn--accent files-md-narrow-overflow"
                  aria-label={t('edit')}
                  title={t('editThisFile')}
                >
                  <PencilIcon size={12} />
                  <span className="files-edit-label">{t('edit')}</span>
                </button>
              )}

              <span className="files-header-divider files-md-overflowable" aria-hidden="true" />

              <button
                type="button"
                onClick={handleCopyPath}
                className="files-toolbar-btn files-toolbar-btn--ghost files-toolbar-btn--icon files-toolbar-btn--copy-path files-md-overflowable"
                aria-label={t('copyRelativePathLower')}
                title={copiedPath ? t('copiedPathTitle') : t('copyRelativePathLower')}
              >
                {copiedPath ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              </button>

              {onRevealInExplorer && (
                <button
                  type="button"
                  onClick={() => onRevealInExplorer(activeTab.relativePath)}
                  className="files-toolbar-btn files-toolbar-btn--ghost files-toolbar-btn--icon files-md-overflowable"
                  aria-label={t('revealShort')}
                  title={revealTitle}
                >
                  <FolderSearchIcon size={12} />
                </button>
              )}

              {onOpenInDefaultApp && (
                <button
                  type="button"
                  onClick={() => onOpenInDefaultApp(activeTab.relativePath)}
                  className="files-toolbar-btn files-toolbar-btn--ghost files-toolbar-btn--icon files-md-overflowable"
                  aria-label={t('open')}
                  title={t('openWithSystemDefaultApp')}
                >
                  <ExternalLinkIcon size={12} />
                </button>
              )}

              {onDeleteEntry && canDeleteActive && (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteOpen((prev) => !prev)}
                  className={`files-toolbar-btn files-toolbar-btn--ghost files-toolbar-btn--icon files-toolbar-btn--danger files-md-overflowable${
                    confirmDeleteOpen ? ' active' : ''
                  }`}
                  aria-label={t('deleteNamedFile', { name: activeTab.name })}
                  title={t('deleteNamedFile', { name: activeTab.name })}
                >
                  <TrashIcon size={12} />
                </button>
              )}

              <div className="files-header-more-wrap">
                <button
                  type="button"
                  className={`files-toolbar-btn files-toolbar-btn--ghost files-toolbar-btn--icon${moreMenuOpen ? ' active' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  aria-label={t('moreFileActionsAria')}
                  title={t('moreActionsTitle')}
                  onClick={() => setMoreMenuOpen((prev) => !prev)}
                >
                  <MoreHorizontalIcon size={12} />
                </button>
                {moreMenuOpen && (
                  <>
                    <div
                      className="files-popover-backdrop"
                      onClick={() => setMoreMenuOpen(false)}
                    />
                    <div
                      role="menu"
                      aria-label={t('moreFileActionsAria')}
                      className="ui-menu files-header-more-menu"
                    >
                      {isMarkdown && mdViewMode === 'preview' && (
                        <button
                          type="button"
                          role="menuitem"
                          className="files-open-tab-select"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setShowOutline((prev) => !prev);
                          }}
                        >
                          <ListTreeIcon size={12} />
                          <span>{showOutline ? t('hideOutline') : t('showOutline')}</span>
                        </button>
                      )}
                      {isTextFile && (
                        <button
                          type="button"
                          role="menuitem"
                          className="files-open-tab-select"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onToggleEditMode();
                          }}
                        >
                          <PencilIcon size={12} />
                          <span>{t('edit')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        className="files-open-tab-select"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          handleCopyPath();
                        }}
                      >
                        <CopyIcon size={12} />
                        <span>{t('copyRelativePathLower')}</span>
                      </button>
                      {onRevealInExplorer && (
                        <button
                          type="button"
                          role="menuitem"
                          className="files-open-tab-select"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onRevealInExplorer(activeTab.relativePath);
                          }}
                        >
                          <FolderSearchIcon size={12} />
                          <span>{revealTitle}</span>
                        </button>
                      )}
                      {onOpenInDefaultApp && (
                        <button
                          type="button"
                          role="menuitem"
                          className="files-open-tab-select"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onOpenInDefaultApp(activeTab.relativePath);
                          }}
                        >
                          <ExternalLinkIcon size={12} />
                          <span>{t('openWithDefaultApp')}</span>
                        </button>
                      )}
                      {onDeleteEntry && canDeleteActive && (
                        <button
                          type="button"
                          role="menuitem"
                          className="files-open-tab-select files-header-more-danger"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setConfirmDeleteOpen(true);
                          }}
                        >
                          <TrashIcon size={12} />
                          <span>{t('delete')}</span>
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="files-header-left">
              <FilesBreadcrumbs
                inline
                workspaceName={workspaceName}
                rootEntry={rootEntry}
                activeTab={activeTab}
                activeFolderPath={activeFolderPath}
                pathToEntryId={pathToEntryId}
                expandedFolders={expandedFolders}
                isModified={isModified}
                onSelectActiveFile={onSelectTab}
                onSetActiveFolderPath={onSetActiveFolderPath}
                onToggleFolder={onToggleFolder}
              />

              <button
                type="button"
                disabled={!isModified || isSaving}
                onClick={onSave}
                className="files-toolbar-btn files-save-btn"
                title={t('saveChangesTitle')}
              >
                <SaveIcon size={12} />
                <span>{isSaving ? t('savingEllipsis') : t('save')}</span>
              </button>

              <span role="status" className="files-doc-status files-header-meta">
                {isModified ? t('unsavedLabel') : t('savedLabel')} · {(activeTab.encoding || 'UTF-8').toUpperCase()} ·{' '}
                {(activeTab.lineEnding || 'LF').toUpperCase()}
              </span>

              <label className="files-autosave-toggle">
                <input
                  type="checkbox"
                  checked={autoSave}
                  onChange={(e) => onToggleAutoSave(e.target.checked)}
                />
                <span>{t('autoSaveLabel')}</span>
              </label>

              {isModified && !isSaving && (
                <button
                  type="button"
                  onClick={onDiscardAndReload}
                  className="files-toolbar-btn"
                >
                  {t('discard')}
                </button>
              )}

              <button
                type="button"
                onClick={onReloadFromDisk}
                className="files-toolbar-btn"
                title={t('reloadFromDisk')}
              >
                <RotateCcwIcon size={12} className={loadingContent ? 'icon-spin' : ''} />
                <span>{t('reload')}</span>
              </button>
            </div>

            <div className="files-header-actions">
              <button
                type="button"
                onClick={onToggleEditMode}
                className="files-toolbar-btn files-toolbar-btn--subtle"
                title={t('exitEditModeTitle')}
              >
                <EyeIcon size={12} />
                <span>{t('done')}</span>
              </button>
            </div>
          </>
        )}
        </div>
      </div>

      {loadingContent && (
        <div
          className="files-loading-bar"
          data-testid="files-loading-bar"
          role="progressbar"
          aria-label={t('readingEllipsis')}
        />
      )}

      {confirmDeleteOpen && (
        <div className="files-confirm-bar" role="alertdialog" aria-label={t('confirmDeleteAria', { name: activeTab.name })}>
          <span className="files-confirm-bar-text">
            {t('deleteFromDiskPrefix')} <strong>{activeTab.name}</strong> {t('deleteFromDiskSuffix')}
          </span>
          <div className="files-confirm-bar-actions">
            <button
              type="button"
              className="files-toolbar-btn"
              onClick={() => setConfirmDeleteOpen(false)}
              disabled={isDeleting}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className="files-toolbar-btn files-toolbar-btn--danger-solid"
              onClick={() => void handleConfirmDelete()}
              disabled={isDeleting}
            >
              <TrashIcon size={12} />
              <span>{isDeleting ? t('deletingEllipsis') : t('delete')}</span>
            </button>
          </div>
        </div>
      )}

      {fileError && (
        <p className="files-editor-error" role="alert">
          <AlertCircleIcon size={13} className="files-editor-error-icon" />
          {fileError}
        </p>
      )}

      {/* Content Surface */}
      {activeMedia ? (
        <MediaPreviewPane
          name={activeTab.name}
          relativePath={activeTab.relativePath}
          media={activeMedia}
          revealTitle={revealTitle}
          onTelemetryChange={setMediaTelemetry}
          onRevealInExplorer={onRevealInExplorer}
          onOpenInDefaultApp={onOpenInDefaultApp}
        />
      ) : activeTab.isUnsupportedBinary ? (
        <div className="files-unsupported-surface">
          <div className="files-unsupported-card">
            <div className="files-unsupported-icon-wrap">
              {getFileIcon(activeTab.name, 44)}
            </div>
            <h3 className="files-unsupported-title">{activeTab.name}</h3>
            <p className="files-unsupported-path">{activeTab.relativePath}</p>
            <p className="files-unsupported-desc">
              {t('unsupportedBinaryDesc')}
            </p>
            <div className="files-unsupported-actions">
              {onRevealInExplorer && (
                <button
                  type="button"
                  onClick={() => onRevealInExplorer(activeTab.relativePath)}
                  className="files-unsupported-btn primary-button"
                  title={revealTitle}
                >
                  <FolderSearchIcon size={14} />
                  <span>{revealTitle}</span>
                </button>
              )}
              {onOpenInDefaultApp && (
                <button
                  type="button"
                  onClick={() => onOpenInDefaultApp(activeTab.relativePath)}
                  className="files-unsupported-btn chrome-button"
                  title={t('openWithSystemDefaultApp')}
                >
                  <ExternalLinkIcon size={14} />
                  <span>{t('openInDefaultApp')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      ) : isEditMode ? (
        <div className="files-edit-area">
          <pre
            ref={gutterRef}
            aria-hidden="true"
            className="files-edit-gutter"
          >
            {Array.from({ length: lineCount }, (_, i) => i + 1).join('\n')}
          </pre>
          <div className="files-edit-surface">
            <textarea
              ref={textareaRef}
              className="files-edit-text"
              value={activeTab.draftText}
              onChange={(e) => onDraftChange(e.target.value)}
              onScroll={handleTextareaScroll}
              spellCheck={false}
              wrap="off"
            />
          </div>
        </div>
      ) : isMarkdown && mdViewMode === 'preview' ? (
        <MarkdownPreviewPane
          text={activeTab.draftText}
          relativePath={activeTab.relativePath}
          workspaceId={workspaceId}
          onNavigateInternalFile={onNavigateInternalFile}
          showOutline={showOutline}
          onToggleOutline={handleToggleOutline}
        />
      ) : isHtml && mdViewMode === 'preview' ? (
        <HtmlPreviewPane
          html={activeTab.draftText}
          title={activeTab.name}
          relativePath={activeTab.relativePath}
          workspaceId={workspaceId}
        />
      ) : (
        <VirtualizedCodeViewer
          text={activeTab.draftText}
          targetLine={targetLine}
          filePath={activeTab.relativePath}
        />
      )}

      <footer className="files-status-bar">
        <span className="files-status-path" title={activeTab.relativePath}>
          {activeTab.relativePath}
        </span>
        <div className="files-status-meta">
          {activeTab.revision && (
            <span
              className="files-status-rev"
              title={t('revisionTitle', { revision: activeTab.revision })}
            >
              rev:{activeTab.revision.slice(0, 8)}…
            </span>
          )}
          <span className="files-status-position" data-testid="files-status-meta">
            {footerMetaText}
          </span>
        </div>
      </footer>
    </div>
  );
};

export const CodeEditorPane = React.memo(CodeEditorPaneInner);
