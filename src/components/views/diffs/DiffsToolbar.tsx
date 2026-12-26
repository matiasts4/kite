import React from 'react';
import { Server } from 'lucide-react';
import type { DiffLineStat } from '../../../lib/diffs/diffRendering';
import { DiffStatBadge } from '../../diffs/DiffStatBadge';
import {
  ColumnsGlyph,
  RowsGlyph,
  WrapTextGlyph,
  FolderTreeGlyph,
  ChevronsUpDownGlyph,
  ChevronsDownUpGlyph,
  CheckGlyph,
  ListGlyph,
  PilcrowGlyph,
  HideTestsGlyph,
} from '../../dockIcons';
import {
  FolderIcon,
  CheckIcon,
  FileTextIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
} from '../files/FileIcons';
import { RefreshIcon } from '../../code/codeIcons';
import { useDiffsMenuPresence } from './diffsMotion';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

export interface DiffsToolbarProps {
  workspaces?: Array<{ id: string; name?: string; displayName?: string }>;
  currentWsId: string | null;
  activeWorkspaceName: string | null;
  remoteHostLabel?: string | null;
  onSelectWorkspaceId: (id: string) => void;
  filter: 'all' | 'staged' | 'unstaged';
  setFilter: (f: 'all' | 'staged' | 'unstaged') => void;
  allFilesCount: number;
  stagedFilesCount: number;
  unstagedFilesCount: number;
  gitLoading: boolean;
  onRefresh: () => void;
  isNarrow: boolean;
  viewMode: 'focused' | 'stream';
  setViewMode: React.Dispatch<React.SetStateAction<'focused' | 'stream'>>;
  layout: 'unified' | 'split';
  setLayout: (l: 'unified' | 'split') => void;
  wordWrap: boolean;
  setWordWrap: React.Dispatch<React.SetStateAction<boolean>>;
  ignoreWhitespace: boolean;
  setIgnoreWhitespace: React.Dispatch<React.SetStateAction<boolean>>;
  hideTestFiles: boolean;
  setHideTestFiles: React.Dispatch<React.SetStateAction<boolean>>;
  totalStats?: DiffLineStat;
  fileTreeOpen: boolean;
  setFileTreeOpen: React.Dispatch<React.SetStateAction<boolean>>;
  allCollapsed: boolean;
  onToggleAllCollapse: () => void;
  displayedFilesCount: number;
}

export const DiffsToolbar: React.FC<DiffsToolbarProps> = ({
  workspaces,
  currentWsId,
  activeWorkspaceName,
  remoteHostLabel = null,
  onSelectWorkspaceId,
  filter,
  setFilter,
  allFilesCount,
  stagedFilesCount,
  unstagedFilesCount,
  gitLoading,
  onRefresh,
  isNarrow,
  viewMode,
  setViewMode,
  layout,
  setLayout,
  wordWrap,
  setWordWrap,
  ignoreWhitespace,
  setIgnoreWhitespace,
  hideTestFiles,
  setHideTestFiles,
  totalStats,
  fileTreeOpen,
  setFileTreeOpen,
  allCollapsed,
  onToggleAllCollapse,
  displayedFilesCount,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const [isFolderMenuOpen, setIsFolderMenuOpen] = React.useState<boolean>(false);
  const folderMenuPresence = useDiffsMenuPresence(isFolderMenuOpen);

  const moreMenuRef = React.useRef<HTMLDivElement>(null);
  const [moreMenuOpen, setMoreMenuOpen] = React.useState<boolean>(false);
  const moreMenuPresence = useDiffsMenuPresence(moreMenuOpen);

  React.useEffect(() => {
    if (!moreMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

  return (
    <nav className="diffs-toolbar" aria-label={t('diffsToolbarAria')}>
      {/* Left: Remote Host Pill (when active thread is remote), Folder Picker & Filter Pills */}
      <div className="diffs-toolbar-left">
        {remoteHostLabel ? (
          <span
            className="diffs-toolbar__remote-badge"
            data-testid="diffs-toolbar-remote-host-badge"
            title={`Remote diffs · ${remoteHostLabel}`}
          >
            <Server size={11} aria-hidden="true" />
            <span className="diffs-toolbar__remote-badge-label">
              {remoteHostLabel}
            </span>
          </span>
        ) : null}
        {workspaces && workspaces.length > 0 && (
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="_folderButton"
              aria-expanded={isFolderMenuOpen}
              aria-haspopup="menu"
              aria-label={t('folderAria', { name: activeWorkspaceName ?? t('noneLower') })}
              onClick={() => setIsFolderMenuOpen((prev) => !prev)}
              title={t('switchDiffFolderTitle')}
              style={{
                height: '24px',
                padding: '0 8px',
                fontSize: '11px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                borderRadius: 'var(--radius-chip, 12px)',
                background: 'var(--block-fill, rgba(255, 255, 255, 0.05))',
                border: '1px solid var(--block-stroke, rgba(255, 255, 255, 0.08))',
                color: 'var(--text-primary, #f1f5f9)',
                cursor: 'pointer',
                maxWidth: '160px',
              }}
            >
              <FolderIcon size={12} style={{ color: 'var(--accent, #6366f1)', flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeWorkspaceName ?? t('selectFolder')}
              </span>
              <ChevronDownIcon size={10} style={{ opacity: 0.6, flexShrink: 0 }} />
            </button>

            {folderMenuPresence.mounted && (
              <>
                <div
                  style={{ position: 'fixed', inset: 0, zIndex: 49 }}
                  onClick={() => setIsFolderMenuOpen(false)}
                />
                <div
                  role="menu"
                  aria-label={t('selectWorkspaceFolderAria')}
                  className={`ui-menu diffs-overflow-menu diffs-overflow-menu--anchor-left scroll-quiet${
                    folderMenuPresence.motionClass ? ` ${folderMenuPresence.motionClass}` : ''
                  }`}
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 4px)',
                    marginTop: 0,
                    zIndex: 50,
                    minWidth: '200px',
                  }}
                >
                  <div className="ui-menu__header" style={{ padding: '6px 10px' }}>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: '11px',
                        color: 'var(--text-primary, #f0f6fc)',
                      }}
                    >
                      {t('showDiffsFrom')}
                    </div>
                  </div>
                  <div
                    style={{
                      height: '1px',
                      background: 'var(--separator, rgba(255,255,255,0.08))',
                      margin: '4px 0',
                    }}
                  />
                  {workspaces.map((ws) => (
                    <button
                      key={ws.id}
                      type="button"
                      role="menuitem"
                      className={`ui-menu__row${ws.id === currentWsId ? ' active' : ''}`}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '6px 10px',
                        background: ws.id === currentWsId ? 'var(--hover-fill, rgba(255,255,255,0.08))' : 'transparent',
                        border: 'none',
                        color: 'var(--text-primary, #f0f6fc)',
                        fontSize: '11px',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                      onClick={() => {
                        onSelectWorkspaceId(ws.id);
                        setIsFolderMenuOpen(false);
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <FolderIcon size={12} style={{ color: 'var(--accent, #6366f1)' }} />
                        <span>{ws.displayName ?? ws.name ?? t('workspaceFallback')}</span>
                      </span>
                      {ws.id === currentWsId && <CheckIcon size={11} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        <button
          type="button"
          className={`diffs-filter-pill ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
        >
          <span>{t('filterAll')}</span>
          <span style={{ opacity: 0.7, fontFamily: 'var(--font-mono, monospace)' }}>
            ({allFilesCount})
          </span>
        </button>
        <button
          type="button"
          className={`diffs-filter-pill ${filter === 'staged' ? 'active' : ''}`}
          onClick={() => setFilter('staged')}
        >
          <span>{t('filterStaged')}</span>
          <span style={{ opacity: 0.7, fontFamily: 'var(--font-mono, monospace)' }}>
            ({stagedFilesCount})
          </span>
        </button>
        <button
          type="button"
          className={`diffs-filter-pill ${filter === 'unstaged' ? 'active' : ''}`}
          onClick={() => setFilter('unstaged')}
        >
          <span>{t('filterUnstaged')}</span>
          <span style={{ opacity: 0.7, fontFamily: 'var(--font-mono, monospace)' }}>
            ({unstagedFilesCount})
          </span>
        </button>
      </div>

      {/* Right: Controls & Toggles */}
      <div className="diffs-toolbar-right">
        {totalStats && (
          <DiffStatBadge
            additions={totalStats.additions}
            deletions={totalStats.deletions}
            title={t('totalAdditionsDeletionsTitle')}
          />
        )}

        {/* Refresh git */}
        <button
          type="button"
          className="diffs-tool-btn"
          onClick={onRefresh}
          title={t('refreshChanges')}
          aria-label={t('refreshChanges')}
        >
          <RefreshIcon size={12} className={gitLoading ? 'icon-spin' : ''} />
        </button>

        {!isNarrow ? (
          <>
            {/* View Presentation Mode Toggle: Focused vs Stream */}
            <button
              type="button"
              className={`diffs-filter-pill ${viewMode === 'focused' ? 'active' : ''}`}
              onClick={() => setViewMode((m) => (m === 'focused' ? 'stream' : 'focused'))}
              title={viewMode === 'focused' ? t('switchToStreamTitle') : t('switchToFocusedTitle')}
              aria-label={t('toggleViewModeAria')}
              style={{ fontSize: '10.5px' }}
            >
              {viewMode === 'focused' ? t('viewModeFocused') : t('viewModeStream')}
            </button>

            {/* Expand / Collapse All (active in Stream mode) */}
            {viewMode === 'stream' && displayedFilesCount > 0 && (
              <button
                type="button"
                className="diffs-tool-btn"
                onClick={onToggleAllCollapse}
                title={allCollapsed ? t('expandAllFiles') : t('collapseAllFiles')}
                aria-label={allCollapsed ? t('expandAllFiles') : t('collapseAllFiles')}
              >
                {allCollapsed ? <ChevronsUpDownGlyph size={13} /> : <ChevronsDownUpGlyph size={13} />}
              </button>
            )}

            <div className="diffs-sep" />

            {/* View Mode Toggle: Unified vs Split */}
            <button
              type="button"
              className={`diffs-tool-btn ${layout === 'unified' ? 'active' : ''}`}
              onClick={() => setLayout('unified')}
              title={t('unifiedDiffViewTitle')}
              aria-label={t('unifiedDiffViewAria')}
            >
              <RowsGlyph size={13} />
            </button>
            <button
              type="button"
              className={`diffs-tool-btn ${layout === 'split' ? 'active' : ''}`}
              onClick={() => setLayout('split')}
              title={t('splitDiffViewTitle')}
              aria-label={t('splitDiffViewAria')}
            >
              <ColumnsGlyph size={13} />
            </button>

            <div className="diffs-sep" />

            {/* Ignore Whitespace Toggle */}
            <button
              type="button"
              className={`diffs-tool-btn ${ignoreWhitespace ? 'active' : ''}`}
              onClick={() => setIgnoreWhitespace((v) => !v)}
              aria-pressed={ignoreWhitespace}
              title={ignoreWhitespace ? t('showWhitespaceChanges') : t('ignoreWhitespaceChanges')}
              aria-label={ignoreWhitespace ? t('showWhitespaceChanges') : t('ignoreWhitespaceChanges')}
            >
              <PilcrowGlyph size={13} />
            </button>

            {/* Hide Test Files Toggle */}
            <button
              type="button"
              className={`diffs-tool-btn ${hideTestFiles ? 'active' : ''}`}
              onClick={() => setHideTestFiles((v) => !v)}
              aria-pressed={hideTestFiles}
              title={hideTestFiles ? t('showTestFiles') : t('hideTestFiles')}
              aria-label={hideTestFiles ? t('showTestFiles') : t('hideTestFiles')}
            >
              <HideTestsGlyph size={13} />
            </button>

            {/* Word Wrap Toggle */}
            <button
              type="button"
              className={`diffs-tool-btn ${wordWrap ? 'active' : ''}`}
              onClick={() => setWordWrap((v) => !v)}
              aria-pressed={wordWrap}
              title={wordWrap ? t('disableLineWrapping') : t('enableLineWrapping')}
              aria-label={wordWrap ? t('disableLineWrapping') : t('enableLineWrapping')}
            >
              <WrapTextGlyph size={13} />
            </button>
          </>
        ) : (
          /* Compact Overflow Menu (•••) for Narrow Dock Widths */
          <div className="diffs-more-menu-wrapper" ref={moreMenuRef}>
            <button
              type="button"
              className={`diffs-tool-btn ${moreMenuOpen ? 'active' : ''}`}
              onClick={() => setMoreMenuOpen((v) => !v)}
              title={t('diffDisplayOptions')}
              aria-label={t('diffDisplayOptions')}
              aria-expanded={moreMenuOpen}
              aria-haspopup="menu"
            >
              <MoreHorizontalIcon size={13} />
            </button>

            {moreMenuPresence.mounted && (
              <div
                role="menu"
                aria-label={t('diffDisplayOptions')}
                className={`ui-menu diffs-overflow-menu scroll-quiet${
                  moreMenuPresence.motionClass ? ` ${moreMenuPresence.motionClass}` : ''
                }`}
              >
                <div className="ui-menu__header" role="presentation">
                  <span className="ui-menu__title">{t('diffOptionsTitle')}</span>
                </div>
                <div aria-hidden="true" className="ui-menu__rule" />

                <div className="ui-menu__heading" role="presentation">
                  {t('viewModeHeading')}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className={`ui-menu__row ${viewMode === 'focused' ? 'active' : ''}`}
                  onClick={() => {
                    setViewMode('focused');
                    setMoreMenuOpen(false);
                  }}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <FileTextIcon size={12} />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{t('viewModeFocused')}</span>
                  </span>
                  {viewMode === 'focused' && (
                    <span className="ui-menu__status">
                      <CheckGlyph size={11} />
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={`ui-menu__row ${viewMode === 'stream' ? 'active' : ''}`}
                  onClick={() => {
                    setViewMode('stream');
                    setMoreMenuOpen(false);
                  }}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <ListGlyph size={12} />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{t('streamAllFilesOption')}</span>
                  </span>
                  {viewMode === 'stream' && (
                    <span className="ui-menu__status">
                      <CheckGlyph size={11} />
                    </span>
                  )}
                </button>

                <div aria-hidden="true" className="ui-menu__rule" />
                <div className="ui-menu__heading" role="presentation">
                  {t('diffLayoutHeading')}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className={`ui-menu__row ${layout === 'unified' ? 'active' : ''}`}
                  onClick={() => {
                    setLayout('unified');
                    setMoreMenuOpen(false);
                  }}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <RowsGlyph size={12} />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{t('unifiedStackedOption')}</span>
                  </span>
                  {layout === 'unified' && (
                    <span className="ui-menu__status">
                      <CheckGlyph size={11} />
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={`ui-menu__row ${layout === 'split' ? 'active' : ''}`}
                  onClick={() => {
                    setLayout('split');
                    setMoreMenuOpen(false);
                  }}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <ColumnsGlyph size={12} />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{t('splitSideBySideOption')}</span>
                  </span>
                  {layout === 'split' && (
                    <span className="ui-menu__status">
                      <CheckGlyph size={11} />
                    </span>
                  )}
                </button>

                <div aria-hidden="true" className="ui-menu__rule" />
                <div className="ui-menu__heading" role="presentation">
                  {t('formattingHeading')}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className={`ui-menu__row ${wordWrap ? 'active' : ''}`}
                  onClick={() => {
                    setWordWrap((w) => !w);
                  }}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <WrapTextGlyph size={12} />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{t('wrapLinesOption')}</span>
                  </span>
                  {wordWrap && (
                    <span className="ui-menu__status">
                      <CheckGlyph size={11} />
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className={`ui-menu__row ${ignoreWhitespace ? 'active' : ''}`}
                  onClick={() => {
                    setIgnoreWhitespace((v) => !v);
                  }}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <PilcrowGlyph size={12} />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{t('ignoreWhitespaceOption')}</span>
                  </span>
                  {ignoreWhitespace && (
                    <span className="ui-menu__status">
                      <CheckGlyph size={11} />
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className={`ui-menu__row ${hideTestFiles ? 'active' : ''}`}
                  onClick={() => {
                    setHideTestFiles((v) => !v);
                  }}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <HideTestsGlyph size={12} />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{t('hideTestFiles')}</span>
                  </span>
                  {hideTestFiles && (
                    <span className="ui-menu__status">
                      <CheckGlyph size={11} />
                    </span>
                  )}
                </button>

                {viewMode === 'stream' && displayedFilesCount > 0 && (
                  <>
                    <div aria-hidden="true" className="ui-menu__rule" />
                    <div className="ui-menu__heading" role="presentation">
                      {t('cardsHeading')}
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      className="ui-menu__row"
                      onClick={() => {
                        onToggleAllCollapse();
                        setMoreMenuOpen(false);
                      }}
                    >
                      <span aria-hidden="true" className="ui-menu__icon">
                        {allCollapsed ? (
                          <ChevronsUpDownGlyph size={12} />
                        ) : (
                          <ChevronsDownUpGlyph size={12} />
                        )}
                      </span>
                      <span className="ui-menu__label">
                        <span className="ui-menu__row-title">
                          {allCollapsed ? t('expandAllFiles') : t('collapseAllFiles')}
                        </span>
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* File Tree Drawer Toggle */}
        <button
          type="button"
          className={`diffs-tool-btn ${fileTreeOpen ? 'active' : ''}`}
          onClick={() => setFileTreeOpen((v) => !v)}
          title={fileTreeOpen ? t('hideFileTree') : t('showFileTree')}
          aria-label={fileTreeOpen ? t('hideFileTree') : t('showFileTree')}
        >
          <FolderTreeGlyph size={13} />
        </button>
      </div>
    </nav>
  );
};
