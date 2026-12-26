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
    <nav
      className={isNarrow ? 'diffs-toolbar diffs-toolbar--narrow' : 'diffs-toolbar'}
      aria-label={t('diffsToolbarAria')}
    >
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
          <div className="diffs-folder-picker">
            <button
              type="button"
              className="diffs-folder-btn"
              aria-expanded={isFolderMenuOpen}
              aria-haspopup="menu"
              aria-label={t('folderAria', { name: activeWorkspaceName ?? t('noneLower') })}
              onClick={() => setIsFolderMenuOpen((prev) => !prev)}
              title={t('switchDiffFolderTitle')}
            >
              <FolderIcon size={12} className="diffs-folder-icon" />
              <span className="diffs-folder-label">
                {activeWorkspaceName ?? t('selectFolder')}
              </span>
              <ChevronDownIcon size={10} className="diffs-folder-caret" />
            </button>

            {folderMenuPresence.mounted && (
              <>
                <div
                  className="diffs-folder-backdrop"
                  onClick={() => setIsFolderMenuOpen(false)}
                />
                <div
                  role="menu"
                  aria-label={t('selectWorkspaceFolderAria')}
                  className={`ui-menu diffs-overflow-menu diffs-overflow-menu--anchor-left diffs-folder-menu scroll-quiet${
                    folderMenuPresence.motionClass ? ` ${folderMenuPresence.motionClass}` : ''
                  }`}
                >
                  <div className="ui-menu__header">
                    <span className="ui-menu__title">{t('showDiffsFrom')}</span>
                  </div>
                  <div className="ui-menu__rule" aria-hidden="true" />
                  {workspaces.map((ws) => (
                    <button
                      key={ws.id}
                      type="button"
                      role="menuitem"
                      className={`ui-menu__row diffs-folder-menu-row${ws.id === currentWsId ? ' active' : ''}`}
                      onClick={() => {
                        onSelectWorkspaceId(ws.id);
                        setIsFolderMenuOpen(false);
                      }}
                    >
                      <span className="diffs-folder-menu-item">
                        <FolderIcon size={12} className="diffs-folder-icon" />
                        <span className="ui-menu__row-title">
                          {ws.displayName ?? ws.name ?? t('workspaceFallback')}
                        </span>
                      </span>
                      {ws.id === currentWsId && (
                        <span className="ui-menu__status">
                          <CheckIcon size={11} />
                        </span>
                      )}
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
          <span className="diffs-filter-count">({allFilesCount})</span>
        </button>
        <button
          type="button"
          className={`diffs-filter-pill ${filter === 'staged' ? 'active' : ''}`}
          onClick={() => setFilter('staged')}
        >
          <span>{t('filterStaged')}</span>
          <span className="diffs-filter-count">({stagedFilesCount})</span>
        </button>
        <button
          type="button"
          className={`diffs-filter-pill ${filter === 'unstaged' ? 'active' : ''}`}
          onClick={() => setFilter('unstaged')}
        >
          <span>{t('filterUnstaged')}</span>
          <span className="diffs-filter-count">({unstagedFilesCount})</span>
        </button>
      </div>

      {/* Right: Controls & Toggles */}
      <div className="diffs-toolbar-right">
        {!isNarrow && totalStats && (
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
              className={`diffs-filter-pill diffs-viewmode-pill ${viewMode === 'focused' ? 'active' : ''}`}
              onClick={() => setViewMode((m) => (m === 'focused' ? 'stream' : 'focused'))}
              title={viewMode === 'focused' ? t('switchToStreamTitle') : t('switchToFocusedTitle')}
              aria-label={t('toggleViewModeAria')}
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
