import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Eye,
  Pencil,
  RotateCcw,
  Save,
} from 'lucide-react';
import { invokeCommand, isTauriEnvironment, openFileDefault, revealFile } from '../../lib/ipc';
import { isAbsoluteFilePath, parseFileTarget } from '../../lib/fileTarget';
import { getHtmlOpenTarget, isHtmlFilePath } from '../../lib/htmlPreviewPreference';
import { useMessages } from '../../lib/i18n';
import { filesDiffsMessages } from '../../lib/i18n/messages/filesDiffs';
import type { FilesTextResponse } from '../../types';
import { STREAMABLE_MEDIA_RE } from '../views/files/fileMediaPatterns';
import { FilePathCopyTrigger } from '../views/files/FilePathCopyTrigger';
import type { MediaSourceInfo } from '../views/files/MediaPreviewPane';
import { isValidRevision64, toHex64String } from '../views/files/syntax';
import { resolveWorkspaceFile, type ResolvedWorkbenchFile } from './resolveWorkbenchFile';
import '../views/files.css';

const VirtualizedCodeViewer = lazy(() =>
  import('../views/files/VirtualizedCodeViewer').then((m) => ({ default: m.VirtualizedCodeViewer })),
);
const ProMarkdownSurface = lazy(() =>
  import('../editor-pro/ProMarkdownSurface').then((m) => ({ default: m.ProMarkdownSurface })),
);
const WorkbenchHtmlSurface = lazy(() =>
  import('./WorkbenchHtmlSurface').then((m) => ({ default: m.WorkbenchHtmlSurface })),
);
const CsvTableViewer = lazy(() =>
  import('../editor-pro/CsvTableViewer').then((m) => ({ default: m.CsvTableViewer })),
);
const MediaPreviewPane = lazy(() =>
  import('../views/files/MediaPreviewPane').then((m) => ({ default: m.MediaPreviewPane })),
);
const FilesView = lazy(() =>
  import('../views/FilesView').then((m) => ({ default: m.FilesView })),
);

const MARKDOWN_EXT_RE = /\.(?:md|mdx)$/i;
const DELIMITED_EXT_RE = /\.(?:csv|tsv)$/i;

const FULL_FLEX: React.CSSProperties = {
  display: 'flex',
  width: '100%',
  height: '100%',
  minWidth: 0,
  minHeight: 0,
};
const FULL_COL: React.CSSProperties = { ...FULL_FLEX, flexDirection: 'column', overflow: 'hidden' };
const EDITOR_HDR_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--space-2, 8px)',
  minHeight: 'var(--vl-control-md, 32px)',
  padding: '0 var(--space-3, 12px)',
  borderBottom: '1px solid var(--shell-seam)',
  fontFamily: 'var(--font-mono)',
  fontSize: 'var(--text-meta)',
  color: 'var(--text-secondary)',
  flexShrink: 0,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
};
const EDITOR_HDR_PATH_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 'var(--space-1, 4px)',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};
const EDITOR_HDR_ACTIONS_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 'var(--space-1, 4px)',
  marginLeft: 'auto',
  flexShrink: 0,
  fontFamily: 'var(--font-sans)',
};

const readAppearance = (): 'light' | 'dark' =>
  typeof document !== 'undefined' &&
  (document.documentElement.dataset?.theme ?? document.documentElement.getAttribute('data-theme')) === 'light'
    ? 'light'
    : 'dark';

function countLines(text: string): number {
  if (!text) return 1;
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

const SurfaceFallback: React.FC = () => (
  <div style={{ ...FULL_FLEX, alignItems: 'center', justifyContent: 'center', background: 'var(--glass-island-bg, var(--pane))' }}>
    <div
      className="loading-spinner"
      style={{ width: 'var(--vl-control-sm, 26px)', height: 'var(--vl-control-sm, 26px)', borderWidth: '2px' }}
    />
  </div>
);

interface ResolvedMetaState {
  kind: ResolvedWorkbenchFile['kind'];
  name: string;
  path: string;
  workspaceId?: string;
  resourceId?: string;
  entryId?: string;
  revision?: string;
  encoding?: string;
  lineEnding?: string;
  editable?: boolean;
}

export interface WorkbenchEditorSurfaceProps {
  workspaceId: string | null;
  filePath: string;
  targetLine: number | null;
  viewMode?: 'preview' | 'code';
  onDirtyChange?: (dirty: boolean) => void;
}

export const WorkbenchEditorSurface: React.FC<WorkbenchEditorSurfaceProps> = ({
  workspaceId,
  filePath,
  targetLine,
  viewMode,
  onDirtyChange,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const target = useMemo(() => parseFileTarget(filePath), [filePath]);
  const cleanPath = target.path;
  const effectiveLine = targetLine ?? target.line;
  const isMedia = STREAMABLE_MEDIA_RE.test(cleanPath);
  const previewKind = isMedia
    ? 'media'
    : MARKDOWN_EXT_RE.test(cleanPath)
      ? 'markdown'
      : isHtmlFilePath(cleanPath)
        ? 'html'
        : DELIMITED_EXT_RE.test(cleanPath)
          ? 'table'
          : 'code';

  const [content, setContent] = useState('');
  const [draftText, setDraftText] = useState('');
  const [media, setMedia] = useState<MediaSourceInfo | null>(null);
  const [resolvedMeta, setResolvedMeta] = useState<ResolvedMetaState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isEditMode, setIsEditMode] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved'>('idle');
  const [reloadNonce, setReloadNonce] = useState(0);

  const gutterRef = useRef<HTMLPreElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReportedDirtyRef = useRef<boolean>(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  const clearSavedTimer = useCallback(() => {
    if (savedTimerRef.current) {
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSavedTimer, [clearSavedTimer]);

  useEffect(() => {
    setIsEditMode(false);
    setSaveError(null);
    setSaveStatus('idle');
    clearSavedTimer();
  }, [workspaceId, cleanPath, clearSavedTimer]);

  useEffect(() => {
    if (!cleanPath || !isTauriEnvironment()) {
      setContent('');
      setDraftText('');
      setMedia(null);
      setResolvedMeta(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSaveError(null);
    const fail = () => {
      if (!cancelled) {
        setError(`Unable to load ${cleanPath}`);
        setContent('');
        setDraftText('');
        setMedia(null);
        setResolvedMeta(null);
      }
    };
    resolveWorkspaceFile(workspaceId, target, isMedia)
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          fail();
          return;
        }
        if (res.kind === 'text') {
          setResolvedMeta({
            kind: 'text',
            name: res.name,
            path: res.path,
            workspaceId: res.workspaceId,
            resourceId: res.resourceId,
            entryId: res.entryId,
            revision: res.revision,
            encoding: res.encoding,
            lineEnding: res.lineEnding,
            editable: res.editable,
          });
          setContent(res.text);
          setDraftText(res.text);
          setMedia(null);
        } else if (res.kind === 'media') {
          setResolvedMeta({ kind: 'media', name: res.name, path: res.path });
          setMedia(res.media);
          setContent('');
          setDraftText('');
        } else if (res.kind === 'directory') {
          setResolvedMeta({ kind: 'directory', name: res.name, path: res.path, workspaceId: res.workspaceId });
          setContent('');
          setDraftText('');
          setMedia(null);
        } else {
          setResolvedMeta({ kind: 'binary', name: res.name, path: res.path });
          setContent('');
          setDraftText('');
          setMedia(null);
        }
      })
      .catch(fail)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, target, cleanPath, isMedia, reloadNonce]);

  const handleRevealPath = useCallback(
    (p: string) => {
      const params = isAbsoluteFilePath(p) ? { workspaceId, path: p } : { workspaceId, relativePath: p };
      void revealFile(params).catch((err) => {
        console.warn('[WorkbenchEditorSurface] reveal_file failed:', err);
      });
    },
    [workspaceId],
  );

  const handleOpenDefaultPath = useCallback(
    (p: string) => {
      const params = isAbsoluteFilePath(p) ? { workspaceId, path: p } : { workspaceId, relativePath: p };
      void openFileDefault(params).catch((err) => {
        console.warn('[WorkbenchEditorSurface] open_file_default failed:', err);
      });
    },
    [workspaceId],
  );

  const renderKind =
    resolvedMeta?.kind === 'media'
      ? 'media'
      : resolvedMeta?.kind === 'binary'
        ? 'binary'
        : previewKind;

  const supportsTextEdit = renderKind === 'code' || renderKind === 'table';
  const hasSaveHandle = Boolean(
    resolvedMeta?.kind === 'text' &&
      resolvedMeta.workspaceId &&
      resolvedMeta.resourceId &&
      resolvedMeta.entryId,
  );
  const isReadOnlyFile =
    resolvedMeta?.kind === 'text' && (resolvedMeta.editable === false || !hasSaveHandle);
  const canEdit = supportsTextEdit && !loading && !error && resolvedMeta?.kind === 'text' && !isReadOnlyFile;
  const isDirty = canEdit && draftText !== content;

  useEffect(() => {
    if (lastReportedDirtyRef.current === isDirty) return;
    lastReportedDirtyRef.current = isDirty;
    onDirtyChangeRef.current?.(isDirty);
  }, [isDirty]);

  useEffect(
    () => () => {
      if (lastReportedDirtyRef.current) {
        lastReportedDirtyRef.current = false;
        onDirtyChangeRef.current?.(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (isEditMode && canEdit) {
      textareaRef.current?.focus();
    }
  }, [isEditMode, canEdit]);

  const handleSave = useCallback(async () => {
    if (
      !resolvedMeta ||
      resolvedMeta.kind !== 'text' ||
      !resolvedMeta.workspaceId ||
      !resolvedMeta.resourceId ||
      !resolvedMeta.entryId ||
      !isDirty ||
      isSaving
    ) {
      return;
    }
    setIsSaving(true);
    setSaveError(null);
    clearSavedTimer();
    try {
      const hexRevision = await toHex64String(resolvedMeta.revision, content);
      if (!isValidRevision64(hexRevision)) {
        throw new Error(t('errInvalidRevision'));
      }
      const saved = await invokeCommand<FilesTextResponse>('save_files_text', {
        supportedSchemaVersion: 1,
        workspaceId: resolvedMeta.workspaceId,
        resourceId: resolvedMeta.resourceId,
        entryId: resolvedMeta.entryId,
        expectedRevision: hexRevision,
        text: draftText,
      });
      const updatedRevision =
        saved?.revision && isValidRevision64(saved.revision) ? saved.revision : hexRevision;
      setContent(draftText);
      setResolvedMeta((prev) =>
        prev
          ? {
              ...prev,
              revision: updatedRevision,
              encoding: saved?.encoding ?? prev.encoding,
              lineEnding: saved?.lineEnding ?? prev.lineEnding,
            }
          : prev,
      );
      setSaveStatus('saved');
      savedTimerRef.current = setTimeout(() => {
        setSaveStatus('idle');
        savedTimerRef.current = null;
      }, 2500);
    } catch (err: unknown) {
      const msg = err && typeof err === 'object' && 'message' in err ? String((err as { message?: unknown }).message || '') : '';
      setSaveError(msg || t('errSaveFile'));
    } finally {
      setIsSaving(false);
    }
  }, [clearSavedTimer, content, draftText, isDirty, isSaving, resolvedMeta, t]);

  const handleDiscard = useCallback(() => {
    setDraftText(content);
    setSaveError(null);
  }, [content]);

  const handleReload = useCallback(() => {
    setSaveError(null);
    setSaveStatus('idle');
    clearSavedTimer();
    setReloadNonce((n) => n + 1);
  }, [clearSavedTimer]);

  const handleTextareaScroll = useCallback(() => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  }, []);

  const handleEditorKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSave();
      }
    },
    [handleSave],
  );

  const editLineCount = useMemo(
    () => (isEditMode ? countLines(draftText) : 0),
    [isEditMode, draftText],
  );

  if (!cleanPath) {
    return (
      <div
        data-testid="workbench-editor-surface"
        data-file-path=""
        data-preview-kind="files"
        style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}
      >
        <Suspense fallback={<SurfaceFallback />}>
          <FilesView workspaceId={workspaceId} />
        </Suspense>
      </div>
    );
  }

  if (resolvedMeta?.kind === 'directory') {
    const targetWsId = resolvedMeta.workspaceId ?? workspaceId;
    return (
      <div
        data-testid="workbench-editor-surface"
        data-file-path={resolvedMeta.path}
        data-preview-kind="files"
        style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}
      >
        <Suspense fallback={<SurfaceFallback />}>
          <FilesView
            workspaceId={targetWsId}
            initialRevealRequest={{
              candidate: resolvedMeta.path,
              workspaceId: targetWsId,
              isDirectory: true,
              collapseTree: false,
            }}
          />
        </Suspense>
      </div>
    );
  }

  const effectivePath = resolvedMeta?.path || cleanPath;

  if (renderKind === 'html' && !loading && !error) {
    const htmlMode = viewMode ?? (getHtmlOpenTarget() === 'code' ? 'code' : 'preview');
    return (
      <div
        data-testid="workbench-editor-surface"
        data-file-path={cleanPath}
        data-preview-kind="html"
        style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}
      >
        <Suspense fallback={<SurfaceFallback />}>
          <WorkbenchHtmlSurface
            title={resolvedMeta?.name || target.basename}
            filePath={effectivePath}
            content={content}
            workspaceId={workspaceId}
            targetLine={effectiveLine}
            defaultMode={htmlMode}
            onRevealInExplorer={handleRevealPath}
          />
        </Suspense>
      </div>
    );
  }

  if (renderKind === 'markdown' && !loading && !error) {
    return (
      <div
        data-testid="workbench-editor-surface"
        data-file-path={cleanPath}
        data-preview-kind="markdown"
        style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}
      >
        <Suspense fallback={<SurfaceFallback />}>
          <ProMarkdownSurface
            value={content}
            sourcePath={effectivePath}
            defaultMode="preview"
            readOnly
            appearance={readAppearance()}
            onRevealInExplorer={handleRevealPath}
          />
        </Suspense>
      </div>
    );
  }

  const showEditArea = isEditMode && canEdit;
  const displayedText = isDirty ? draftText : content;

  return (
    <div
      data-testid="workbench-editor-surface"
      data-file-path={cleanPath}
      data-preview-kind={renderKind}
      data-editing={showEditArea ? 'true' : undefined}
      data-dirty={isDirty ? 'true' : undefined}
      style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}
    >
      <div style={EDITOR_HDR_STYLE}>
        <span style={EDITOR_HDR_PATH_STYLE}>
          {effectivePath ? (
            <FilePathCopyTrigger path={effectivePath} onRevealInExplorer={handleRevealPath} />
          ) : (
            <span>Untitled</span>
          )}
          {!showEditArea && renderKind === 'code' && effectiveLine != null ? <span>:{effectiveLine}</span> : null}
        </span>

        {supportsTextEdit && !loading && !error && resolvedMeta?.kind === 'text' ? (
          <div style={EDITOR_HDR_ACTIONS_STYLE}>
            {showEditArea ? (
              <>
                <span role="status" className="files-doc-status">
                  {isDirty ? t('unsavedLabel') : t('savedLabel')}
                </span>
                <button
                  type="button"
                  disabled={!isDirty || isSaving}
                  onClick={() => void handleSave()}
                  className="files-toolbar-btn files-save-btn"
                  data-testid="workbench-editor-save-btn"
                  title={t('saveChangesTitle')}
                >
                  <Save size={12} aria-hidden="true" />
                  <span>{isSaving ? t('savingEllipsis') : t('save')}</span>
                </button>
                {isDirty && !isSaving ? (
                  <button
                    type="button"
                    onClick={handleDiscard}
                    className="files-toolbar-btn"
                    data-testid="workbench-editor-discard-btn"
                  >
                    {t('discard')}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={handleReload}
                  className="files-toolbar-btn"
                  data-testid="workbench-editor-reload-btn"
                  title={t('reloadFromDisk')}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>{t('reload')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditMode(false)}
                  className="files-toolbar-btn files-toolbar-btn--subtle"
                  data-testid="workbench-editor-done-btn"
                  title={t('exitEditModeTitle')}
                >
                  <Eye size={12} aria-hidden="true" />
                  <span>{t('done')}</span>
                </button>
              </>
            ) : (
              <>
                {isDirty ? (
                  <>
                    <span role="status" className="files-doc-status">
                      {t('unsavedLabel')}
                    </span>
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => void handleSave()}
                      className="files-toolbar-btn files-save-btn"
                      data-testid="workbench-editor-save-btn"
                      title={t('saveChangesTitle')}
                    >
                      <Save size={12} aria-hidden="true" />
                      <span>{isSaving ? t('savingEllipsis') : t('save')}</span>
                    </button>
                  </>
                ) : saveStatus === 'saved' ? (
                  <span role="status" className="files-doc-status">
                    {t('savedLabel')}
                  </span>
                ) : null}
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => setIsEditMode(true)}
                    className="files-toolbar-btn files-toolbar-btn--accent"
                    data-testid="workbench-editor-edit-btn"
                    aria-label={t('edit')}
                    title={t('editThisFile')}
                  >
                    <Pencil size={12} aria-hidden="true" />
                    <span>{t('edit')}</span>
                  </button>
                ) : resolvedMeta.editable === false ? (
                  <span
                    className="files-doc-status"
                    title="Files outside the workspace root are read-only"
                  >
                    Read-only
                  </span>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>

      {saveError ? (
        <p className="files-editor-error" role="alert" data-testid="workbench-editor-save-error">
          <AlertCircle size={13} className="files-editor-error-icon" aria-hidden="true" />
          {saveError}
        </p>
      ) : null}

      <div style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
        {loading ? (
          <SurfaceFallback />
        ) : error ? (
          <div style={{ padding: 'var(--space-4, 16px)', color: 'var(--text-secondary)', fontSize: 'var(--text-caption)' }}>
            {error}
          </div>
        ) : showEditArea ? (
          <div className="files-edit-area">
            <pre ref={gutterRef} aria-hidden="true" className="files-edit-gutter">
              {Array.from({ length: editLineCount }, (_, i) => i + 1).join('\n')}
            </pre>
            <div className="files-edit-surface">
              <textarea
                ref={textareaRef}
                className="files-edit-text"
                data-testid="workbench-editor-textarea"
                aria-label={`Edit ${resolvedMeta?.name || target.basename}`}
                value={draftText}
                onChange={(e) => {
                  setDraftText(e.target.value);
                  if (saveStatus === 'saved') setSaveStatus('idle');
                }}
                onScroll={handleTextareaScroll}
                onKeyDown={handleEditorKeyDown}
                spellCheck={false}
                wrap="off"
              />
            </div>
          </div>
        ) : (
          <Suspense fallback={<SurfaceFallback />}>
            {renderKind === 'media' ? (
              media ? (
                <MediaPreviewPane
                  name={resolvedMeta?.name || target.basename}
                  relativePath={effectivePath}
                  media={media}
                  revealTitle="Reveal in Explorer"
                  onRevealInExplorer={handleRevealPath}
                  onOpenInDefaultApp={handleOpenDefaultPath}
                />
              ) : null
            ) : renderKind === 'binary' ? (
              <div style={{ padding: 'var(--space-4, 16px)', color: 'var(--text-secondary)', fontSize: 'var(--text-caption)' }}>
                Preview is not available for binary file: {resolvedMeta?.name || target.basename}
              </div>
            ) : renderKind === 'table' ? (
              <CsvTableViewer content={displayedText} filePath={cleanPath} />
            ) : (
              <VirtualizedCodeViewer text={displayedText} filePath={cleanPath} targetLine={effectiveLine} />
            )}
          </Suspense>
        )}
      </div>
    </div>
  );
};
