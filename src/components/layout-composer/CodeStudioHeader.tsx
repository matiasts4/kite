import React, { useMemo } from 'react';
import { Columns2, GitFork, Rows2 } from 'lucide-react';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { setLayoutOption } from '../../lib/templates/templateRuntime';
import { useLayoutOptions } from '../../lib/templates/useSurfaceSlot';
import {
  CODE_STUDIO_ACTIVE_SURFACE_KEY,
  type CodeStudioSurfaceId,
} from './IdeStatusBand';
import type { LayoutBandBaseProps } from './layoutComposerTypes';

export const CODE_STUDIO_ACTIVE_FILE_PATH_KEY = 'code-studio.active-file-path';

export interface CodeStudioHeaderProps extends LayoutBandBaseProps {
  onOpenBrowserUrl?: (url: string) => void;
}

export const CodeStudioHeader: React.FC<CodeStudioHeaderProps> = ({
  selectedWorkspaceId,
  onOpenBrowserUrl,
}) => {
  const gitSlice = useModHostSlice('git');
  const portsSlice = useModHostSlice('ports');
  const workbenchOptions = useLayoutOptions('workbench');

  const [activeSurface, setActiveSurface] = useExtensionSharedState<CodeStudioSurfaceId>(
    CODE_STUDIO_ACTIVE_SURFACE_KEY,
    'code-studio-files'
  );
  const [activeFilePath] = useExtensionSharedState<string | null>(
    CODE_STUDIO_ACTIVE_FILE_PATH_KEY,
    null
  );

  const isReviewActive = activeSurface === 'code-studio-diffs';
  const isStacked = workbenchOptions['editor-position'] === 'stacked';
  const worktreeCount = gitSlice.worktrees?.length ?? 0;
  const changedCount = gitSlice.changedCount ?? 0;

  const breadcrumb = useMemo(() => {
    if (!activeFilePath) return null;
    const normalized = activeFilePath.replace(/\\/g, '/').replace(/^\/+|^\.\//g, '').trim();
    if (!normalized) return null;
    const slashIdx = normalized.lastIndexOf('/');
    if (slashIdx === -1) {
      return { parent: null, fileName: normalized };
    }
    return {
      parent: normalized.slice(0, slashIdx),
      fileName: normalized.slice(slashIdx + 1),
    };
  }, [activeFilePath]);

  const activePorts = useMemo(() => {
    if (!portsSlice || portsSlice.length === 0) return [];
    if (!selectedWorkspaceId) return portsSlice;
    const scoped = portsSlice.filter(
      (p) => !p.workspaceId || p.workspaceId === selectedWorkspaceId
    );
    return scoped.length > 0 ? scoped : portsSlice;
  }, [portsSlice, selectedWorkspaceId]);

  const primaryPort = activePorts[0] ?? null;
  const syncLabel =
    gitSlice.ahead > 0 || gitSlice.behind > 0
      ? `${gitSlice.ahead > 0 ? `↑${gitSlice.ahead}` : ''}${gitSlice.behind > 0 ? `↓${gitSlice.behind}` : ''}`
      : null;

  const handleToggleSplit = () => {
    setLayoutOption('workbench', 'editor-position', isStacked ? 'side' : 'stacked');
  };

  const handleOpenPort = () => {
    if (!primaryPort) return;
    const url = primaryPort.url || `http://localhost:${primaryPort.port}`;
    if (onOpenBrowserUrl) {
      onOpenBrowserUrl(url);
      return;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:open-browser-url', { detail: { url } }));
    }
  };

  const splitLabel = isStacked ? 'Switch to side-by-side split' : 'Switch to stacked split';

  return (
    <header
      aria-label="Code Studio toolbar"
      className="cs-header"
      data-testid="code-studio-header"
    >
      <div className="cs-header__left">
        <div
          aria-label="Code Studio surface switch"
          className="cs-tabs"
          data-testid="code-studio-surface-toggle"
          role="tablist"
        >
          <button
            aria-selected={!isReviewActive}
            className="cs-tabs__btn"
            data-testid="code-studio-toggle-code"
            onClick={() => setActiveSurface('code-studio-files')}
            role="tab"
            type="button"
          >
            <span>Code</span>
          </button>
          <button
            aria-selected={isReviewActive}
            className="cs-tabs__btn"
            data-testid="code-studio-toggle-review"
            onClick={() => setActiveSurface('code-studio-diffs')}
            role="tab"
            type="button"
          >
            <span>Review</span>
            {changedCount > 0 && (
              <span className="cs-tabs__count" data-testid="code-studio-changed-count">
                {changedCount}
              </span>
            )}
          </button>
        </div>

        {breadcrumb && (
          <>
            <span aria-hidden="true" className="cs-header__divider" />
            <span
              className="cs-breadcrumb"
              data-testid="code-studio-breadcrumb"
              title={activeFilePath ?? undefined}
            >
              {breadcrumb.parent && (
                <>
                  <span className="cs-breadcrumb__parent">{breadcrumb.parent}</span>
                  <span aria-hidden="true" className="cs-breadcrumb__sep">/</span>
                </>
              )}
              <span className="cs-breadcrumb__file">{breadcrumb.fileName}</span>
            </span>
          </>
        )}
      </div>

      <div className="cs-header__right">
        <span className="cs-meta cs-meta--branch" title="Active Git branch">
          <span className="cs-meta__mono">{gitSlice.branch || 'main'}</span>
          {syncLabel && <span className="cs-meta__sync">{syncLabel}</span>}
        </span>

        {worktreeCount > 1 && (
          <span
            className="cs-meta"
            data-testid="code-studio-worktrees"
            title={`${worktreeCount} Git worktrees`}
          >
            <GitFork aria-hidden="true" size={12} strokeWidth={1.5} />
            <span className="cs-meta__mono">{worktreeCount}</span>
          </span>
        )}

        {primaryPort && (
          <button
            aria-label={`Open ${primaryPort.url || `localhost:${primaryPort.port}`}`}
            className="cs-header__port"
            data-testid="code-studio-port-btn"
            onClick={handleOpenPort}
            title={`Open ${primaryPort.url || `localhost:${primaryPort.port}`}`}
            type="button"
          >
            <span className="cs-meta__mono">
              :{primaryPort.port}
              {activePorts.length > 1 ? ` +${activePorts.length - 1}` : ''}
            </span>
          </button>
        )}

        <button
          aria-label={splitLabel}
          aria-pressed={isStacked}
          className="cs-header__icon-btn"
          data-testid="code-studio-split-toggle"
          onClick={handleToggleSplit}
          title={splitLabel}
          type="button"
        >
          {isStacked ? (
            <Rows2 aria-hidden="true" size={14} strokeWidth={1.5} />
          ) : (
            <Columns2 aria-hidden="true" size={14} strokeWidth={1.5} />
          )}
        </button>
      </div>
    </header>
  );
};
