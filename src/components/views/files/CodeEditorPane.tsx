import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FilesEntry } from '../../../types';
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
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
import { MarkdownPreviewPane } from './MarkdownPreviewPane';
import {
  MediaPreviewPane,
  MediaSourceInfo,
  MediaTelemetry,
  formatByteSize,
  formatDuration,
  formatMediaFormatLabel,
} from './MediaPreviewPane';
import { tokenizeLine } from './syntax';

export function getRevealTitle(): string {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'Reveal in Finder';
    if (/Linux/i.test(ua)) return 'Open in File Manager';
  }
  return 'Reveal in File Explorer';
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

export const CodeEditorPane: React.FC<CodeEditorPaneProps> = ({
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
  const gutterRef = useRef<HTMLPreElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);

  const isMarkdown = Boolean(
    activeTab && !activeTab.mediaInfo && !activeTab.previewData && !activeTab.isUnsupportedBinary &&
      /\.(md|mdx|markdown)$/i.test(activeTab.name)
  );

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
  const revealTitle = getRevealTitle();

  useEffect(() => {
    setConfirmDeleteOpen(false);
    setTabsMenuOpen(false);
    setMoreMenuOpen(false);
    setMediaTelemetry({});
  }, [activeTab?.entryId]);

  useEffect(() => {
    if (isMarkdown) {
      if (targetLine && targetLine > 0) {
        setMdViewMode('code');
      } else {
        setMdViewMode('preview');
      }
    }
  }, [targetLine, activeTab?.entryId, isMarkdown]);

  useEffect(() => {
    if (targetLine && targetLine > 0 && mdViewMode === 'code' && activeLineRef.current) {
      activeLineRef.current.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    }
  }, [targetLine, mdViewMode, activeTab?.entryId]);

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

  if (!activeTab) {
    return (
      <div className="files-editor">
        {(workspaceName || rootEntry) && (
          <div className="files-editor-toolbar files-editor-header" data-testid="files-unified-header">
            <div className="files-header-left">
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
        )}
        <div className="files-empty-state">
          <FileTextIcon size={36} className="files-empty-icon" />
          {fileError ? (
            <div className="files-empty-error">{fileError}</div>
          ) : (
            <span>Select a file from the explorer to view or edit</span>
          )}
        </div>
      </div>
    );
  }

  const lines = isTextFile ? activeTab.draftText.split(/\r?\n/) : [];
  const lineCount = lines.length;
  const sizeLabel = formatByteSize(activeMedia?.byteSize ?? activeTab.byteSize);
  const resLabel =
    mediaTelemetry.width && mediaTelemetry.height
      ? `${mediaTelemetry.width}×${mediaTelemetry.height}`
      : '';
  const durLabel = formatDuration(mediaTelemetry.duration);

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
      return sizeLabel ? `Binary · ${sizeLabel}` : 'Binary / Media';
    }
    if (isMarkdown) {
      return `${mdViewMode === 'preview' ? 'Preview' : 'Source'} · ${lineCount} ${
        lineCount === 1 ? 'line' : 'lines'
      }`;
    }
    return `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;
  })();

  const footerMetaText = (() => {
    if (activeMedia) {
      const fmt = formatMediaFormatLabel(activeTab.name, activeMedia.mime, activeMedia.kind);
      return [fmt, resLabel, durLabel, sizeLabel].filter(Boolean).join(' · ');
    }
    if (activeTab.isUnsupportedBinary) {
      return ['Binary / Media', sizeLabel].filter(Boolean).join(' · ');
    }
    return [
      `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`,
      activeTab.encoding ? activeTab.encoding.toUpperCase() : 'UTF-8',
      (activeTab.lineEnding || 'LF').toUpperCase(),
    ].join(' · ');
  })();

  return (
    <div className="files-editor">
      {/* Unified Single-Row Header (Breadcrumbs + Metadata + Open Tabs Switcher + Actions) */}
      <div
        className={`files-editor-toolbar files-editor-header${
          isMarkdown ? ' files-editor-header--markdown' : ''
        }`}
        data-testid="files-unified-header"
      >
        {!isEditMode || !isTextFile ? (
          <>
            <div className="files-header-left">
              {openFiles.length > 1 && (
                <div className="files-open-tabs-wrap">
                  <button
                    type="button"
                    className={`files-toolbar-btn files-open-tabs-btn${tabsMenuOpen ? ' active' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={tabsMenuOpen}
                    aria-label={`${openFiles.length} open files`}
                    title="Switch open file"
                    onClick={() => setTabsMenuOpen((prev) => !prev)}
                  >
                    <LayersIcon size={12} />
                    <span>{openFiles.length}</span>
                    <ChevronDownIcon size={10} />
                  </button>
                  {tabsMenuOpen && (
                    <>
                      <div
                        className="files-popover-backdrop"
                        onClick={() => setTabsMenuOpen(false)}
                      />
                      <div
                        role="menu"
                        aria-label="Open files"
                        className="ui-menu files-open-tabs-menu"
                      >
                        <div className="ui-menu__header files-open-tabs-menu-header">
                          Open files ({openFiles.length})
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
                                    <span className="files-tab-dot" title="Modified" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="files-tab-close"
                                  aria-label={`Close ${tab.name}`}
                                  title={`Close ${tab.name}`}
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
                aria-label={`Close ${activeTab.name}`}
                title={`Close ${activeTab.name}`}
              >
                <CloseIcon size={10} />
              </button>

              <span className="files-doc-status files-header-meta" data-testid="files-header-meta">
                {headerMetaText}
              </span>
            </div>

            <div className="files-header-actions">
              {isMarkdown && (
                <div className="files-segmented" role="group" aria-label="Markdown view mode">
                  <button
                    type="button"
                    onClick={() => setMdViewMode('preview')}
                    className={`files-segmented-btn${mdViewMode === 'preview' ? ' active' : ''}`}
                    title="View formatted markdown"
                    aria-label="Rendered"
                    aria-pressed={mdViewMode === 'preview'}
                  >
                    <EyeIcon size={12} />
                    <span className="files-segmented-label">Rendered</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMdViewMode('code')}
                    className={`files-segmented-btn${mdViewMode === 'code' ? ' active' : ''}`}
                    title="View raw markdown"
                    aria-label="Source"
                    aria-pressed={mdViewMode === 'code'}
                  >
                    <CodeIcon size={12} />
                    <span className="files-segmented-label">Source</span>
                  </button>
                </div>
              )}

              {isMarkdown && mdViewMode === 'preview' && (
                <button
                  type="button"
                  onClick={() => setShowOutline((prev) => !prev)}
                  className={`files-toolbar-btn files-md-overflowable${showOutline ? ' files-toolbar-btn--active' : ''}`}
                  title={showOutline ? 'Hide document outline' : 'Show document outline'}
                  aria-pressed={showOutline}
                >
                  <ListTreeIcon size={12} />
                  <span className="files-btn-label">Outline</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleCopyPath}
                className="files-toolbar-btn files-toolbar-btn--icon files-toolbar-btn--copy-path files-md-overflowable"
                aria-label="Copy relative path"
                title={copiedPath ? 'Copied path' : 'Copy relative path'}
              >
                {copiedPath ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              </button>

              {onRevealInExplorer && (
                <button
                  type="button"
                  onClick={() => onRevealInExplorer(activeTab.relativePath)}
                  className="files-toolbar-btn files-toolbar-btn--compactable files-md-overflowable"
                  aria-label="Reveal"
                  title={revealTitle}
                >
                  <FolderSearchIcon size={12} />
                  <span className="files-btn-label">Reveal</span>
                </button>
              )}

              {onOpenInDefaultApp && (
                <button
                  type="button"
                  onClick={() => onOpenInDefaultApp(activeTab.relativePath)}
                  className="files-toolbar-btn files-toolbar-btn--compactable files-md-overflowable"
                  aria-label="Open"
                  title="Open with system default application"
                >
                  <ExternalLinkIcon size={12} />
                  <span className="files-btn-label">Open</span>
                </button>
              )}

              {isTextFile && (
                <button
                  type="button"
                  onClick={onToggleEditMode}
                  className="files-toolbar-btn files-toolbar-btn--accent"
                  aria-label="Edit"
                  title="Edit this file"
                >
                  <PencilIcon size={12} />
                  <span className="files-edit-label">Edit</span>
                </button>
              )}

              {onDeleteEntry && canDeleteActive && (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteOpen((prev) => !prev)}
                  className={`files-toolbar-btn files-toolbar-btn--icon files-toolbar-btn--danger files-md-overflowable${
                    confirmDeleteOpen ? ' active' : ''
                  }`}
                  aria-label={`Delete ${activeTab.name}`}
                  title={`Delete ${activeTab.name}`}
                >
                  <TrashIcon size={12} />
                </button>
              )}

              {isMarkdown && (
                <div className="files-header-more-wrap">
                  <button
                    type="button"
                    className={`files-toolbar-btn files-toolbar-btn--icon${moreMenuOpen ? ' active' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={moreMenuOpen}
                    aria-label="More file actions"
                    title="More actions"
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
                        aria-label="More file actions"
                        className="ui-menu files-header-more-menu"
                      >
                        {mdViewMode === 'preview' && (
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
                            <span>{showOutline ? 'Hide outline' : 'Show outline'}</span>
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
                          <span>Copy relative path</span>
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
                            <span>Open with Default App</span>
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
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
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
                title="Save changes (Ctrl+S)"
              >
                <SaveIcon size={12} />
                <span>{isSaving ? 'Saving…' : 'Save'}</span>
              </button>

              <span role="status" className="files-doc-status files-header-meta">
                {isModified ? 'Unsaved' : 'Saved'} · {(activeTab.encoding || 'UTF-8').toUpperCase()} ·{' '}
                {(activeTab.lineEnding || 'LF').toUpperCase()}
              </span>

              <label className="files-autosave-toggle">
                <input
                  type="checkbox"
                  checked={autoSave}
                  onChange={(e) => onToggleAutoSave(e.target.checked)}
                />
                <span>Auto-save</span>
              </label>

              {isModified && !isSaving && (
                <button
                  type="button"
                  onClick={onDiscardAndReload}
                  className="files-toolbar-btn"
                >
                  Discard
                </button>
              )}

              <button
                type="button"
                onClick={onReloadFromDisk}
                className="files-toolbar-btn"
                title="Reload from disk"
              >
                <RotateCcwIcon size={12} className={loadingContent ? 'icon-spin' : ''} />
                <span>Reload</span>
              </button>
            </div>

            <div className="files-header-actions">
              <button
                type="button"
                onClick={onToggleEditMode}
                className="files-toolbar-btn files-toolbar-btn--subtle"
                title="Exit edit mode and view preview"
              >
                <EyeIcon size={12} />
                <span>Done</span>
              </button>
            </div>
          </>
        )}
      </div>

      {confirmDeleteOpen && (
        <div className="files-confirm-bar" role="alertdialog" aria-label={`Confirm delete ${activeTab.name}`}>
          <span className="files-confirm-bar-text">
            Delete <strong>{activeTab.name}</strong> permanently from disk?
          </span>
          <div className="files-confirm-bar-actions">
            <button
              type="button"
              className="files-toolbar-btn"
              onClick={() => setConfirmDeleteOpen(false)}
              disabled={isDeleting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="files-toolbar-btn files-toolbar-btn--danger-solid"
              onClick={() => void handleConfirmDelete()}
              disabled={isDeleting}
            >
              <TrashIcon size={12} />
              <span>{isDeleting ? 'Deleting…' : 'Delete'}</span>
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
              This binary file cannot be previewed directly in Kite. You can reveal it in your
              system file manager or open it with your system&apos;s default application.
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
                  title="Open with system default application"
                >
                  <ExternalLinkIcon size={14} />
                  <span>Open in Default App</span>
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
          onToggleOutline={() => setShowOutline((prev) => !prev)}
        />
      ) : (
        <div className="files-code-scroll">
          <div className="files-code">
            <div aria-hidden="true" className="files-gutter">
              {lines.map((_, idx) => (
                <span
                  key={idx}
                  className={`files-gutter-line ${
                    targetLine === idx + 1 ? 'files-gutter-line--active' : ''
                  }`}
                >
                  {idx + 1}
                </span>
              ))}
            </div>
            <pre className="files-code-text">
              {lines.map((line, lIdx) => {
                const lineNum = lIdx + 1;
                const isTarget = targetLine === lineNum;
                return (
                  <div
                    key={lIdx}
                    ref={isTarget ? activeLineRef : undefined}
                    className={`files-code-line${isTarget ? ' files-code-line--active' : ''}`}
                  >
                    {tokenizeLine(line).map((tok, tIdx) => (
                      <span key={tIdx} className={tok.className}>
                        {tok.text}
                      </span>
                    ))}
                  </div>
                );
              })}
            </pre>
          </div>
        </div>
      )}

      <footer className="files-status-bar">
        <span className="files-status-path" title={activeTab.relativePath}>
          {activeTab.relativePath}
        </span>
        <div className="files-status-meta">
          {activeTab.revision && (
            <span
              className="files-status-rev"
              title={`Revision: ${activeTab.revision}`}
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
