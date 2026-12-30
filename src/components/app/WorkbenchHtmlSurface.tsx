import React, { useEffect, useState } from 'react';
import { Code2, Eye } from 'lucide-react';
import { getAppLocale } from '../../lib/i18n/core';
import { HtmlPreviewPane } from '../views/files/HtmlPreviewPane';
import { FilePathCopyTrigger } from '../views/files/FilePathCopyTrigger';
import { VirtualizedCodeViewer } from '../views/files/VirtualizedCodeViewer';
import '../views/files/html-preview-pane.css';

export interface WorkbenchHtmlSurfaceProps {
  title: string;
  filePath: string;
  content: string;
  workspaceId: string | null;
  targetLine: number | null;
  defaultMode?: 'preview' | 'code';
  onRevealInExplorer?: (path: string) => void;
}

export const WorkbenchHtmlSurface: React.FC<WorkbenchHtmlSurfaceProps> = ({
  title,
  filePath,
  content,
  workspaceId,
  targetLine,
  defaultMode = 'preview',
  onRevealInExplorer,
}) => {
  const isEs = getAppLocale() === 'es';
  const [viewMode, setViewMode] = useState<'preview' | 'code'>(
    targetLine != null && targetLine > 0 ? 'code' : defaultMode
  );

  useEffect(() => {
    setViewMode(targetLine != null && targetLine > 0 ? 'code' : defaultMode);
  }, [filePath, targetLine, defaultMode]);

  return (
    <div
      className="workbench-html-surface"
      data-testid="workbench-html-surface"
      data-html-view-mode={viewMode}
    >
      <div className="workbench-html-surface__header">
        <span className="workbench-html-surface__path">
          <FilePathCopyTrigger path={filePath} onRevealInExplorer={onRevealInExplorer} />
          {viewMode === 'code' && targetLine != null ? <span>:{targetLine}</span> : null}
        </span>
        <div
          className="html-preview-pane__segmented"
          role="group"
          aria-label={isEs ? 'Modo de vista HTML' : 'HTML view mode'}
        >
          <button
            type="button"
            className={`html-preview-pane__seg-btn${viewMode === 'preview' ? ' html-preview-pane__seg-btn--active' : ''}`}
            aria-pressed={viewMode === 'preview'}
            data-testid="workbench-html-mode-preview"
            onClick={() => setViewMode('preview')}
          >
            <Eye size={11} aria-hidden="true" />
            <span>{isEs ? 'Vista previa' : 'Rendered'}</span>
          </button>
          <button
            type="button"
            className={`html-preview-pane__seg-btn${viewMode === 'code' ? ' html-preview-pane__seg-btn--active' : ''}`}
            aria-pressed={viewMode === 'code'}
            data-testid="workbench-html-mode-code"
            onClick={() => setViewMode('code')}
          >
            <Code2 size={11} aria-hidden="true" />
            <span>{isEs ? 'Código' : 'Source'}</span>
          </button>
        </div>
      </div>

      <div className="workbench-html-surface__body">
        {viewMode === 'preview' ? (
          <HtmlPreviewPane
            html={content}
            title={title}
            relativePath={filePath}
            workspaceId={workspaceId}
          />
        ) : (
          <VirtualizedCodeViewer text={content} filePath={filePath} targetLine={targetLine} />
        )}
      </div>
    </div>
  );
};
