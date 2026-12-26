import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode, useCallback, useState } from 'react';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { DiffsView } from './DiffsView';
import { DiffCodeViewer } from './DiffCodeViewer';
import { openDiffsInRightDock, consumePendingDiffPreview } from '../../../lib/diffPreviewNav';
import type { WorkspaceChanges } from '../files/gitTypes';
import type { DiffData } from '../chat/types';
import { MOTION_EXIT_MS } from '../../../motion/contract';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  addDiffComment,
  resetDiffCommentsStoreForTests,
  type DiffPromptDispatchDetail,
} from './DiffInlineComments';
import {
  resetExtensionSharedBusForTests,
  setShared,
} from '../../../lib/extensions/extensionSharedBus';
import { DIFFS_REQUESTED_PATCH_KEY } from './DiffCommentBar';

// Mock git service
function getShadowCodeTexts(root: ParentNode): string[] {
  const containers = Array.from(root.querySelectorAll('diffs-container'));
  return containers
    .map((el) =>
      Array.from(el.shadowRoot?.querySelectorAll('[data-code]') ?? [])
        .map((codeEl) => codeEl.textContent ?? '')
        .join('\n')
    )
    .filter(Boolean);
}

const mockChanges: WorkspaceChanges = {
  isRepo: true,
  branch: 'main',
  workspacePrefix: '',
  upstream: null,
  files: [
    {
      path: 'index.html',
      status: 'modified',
      oldPath: null,
      staged: false,
      unstaged: true,
    },
    {
      path: 'src/main.ts',
      status: 'added',
      oldPath: null,
      staged: true,
      unstaged: false,
    },
  ],
};

const mockFileDiff: DiffData = {
  truncated: false,
  lines: [
    { kind: 'meta', oldNumber: null, newNumber: null, text: 'diff --git a/index.html b/index.html' },
    { kind: 'hunk', oldNumber: null, newNumber: null, text: '@@ -1,2 +1,2 @@' },
    { kind: 'context', oldNumber: 1, newNumber: 1, text: '<!DOCTYPE html>' },
    { kind: 'removed', oldNumber: 2, newNumber: null, text: '<title>Old</title>' },
    { kind: 'added', oldNumber: null, newNumber: 2, text: '<title>New Clean Diff</title>' },
  ],
};

const defaultWorkspaceGitState = () => ({
  gitChanges: mockChanges,
  gitLoading: false,
  gitError: null,
  selectedDiffPath: 'index.html',
  diffData: mockFileDiff,
  diffLoading: false,
  diffError: null,
  gitBusy: null,
  gitWriteError: null,
  commitDraft: 'Initial commit message',
  setCommitDraft: vi.fn(),
  setSelectedDiffPath: vi.fn(),
  setGitWriteError: vi.fn(),
  refreshGit: vi.fn(),
  handleToggleStage: vi.fn(),
  handleStageAll: vi.fn(),
  handleUnstageAll: vi.fn(),
  handleDiscardChanges: vi.fn(),
  handleCommit: vi.fn(),
});

const {
  useWorkspaceGitSpy,
  readWorkspaceFileDiffSpy,
  readWorkspaceDiffFileContentsSpy,
  clearCacheSpy,
} = vi.hoisted(() => ({
  useWorkspaceGitSpy: vi.fn(),
  readWorkspaceFileDiffSpy: vi.fn(),
  readWorkspaceDiffFileContentsSpy: vi.fn(),
  clearCacheSpy: vi.fn(),
}));

vi.mock('../files/useWorkspaceGit', () => ({
  useWorkspaceGit: (...args: unknown[]) => useWorkspaceGitSpy(...args),
}));

vi.mock('../files/gitTypes', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../files/gitTypes');
  return {
    ...actual,
    createWorkspaceGitService: () => ({
      readWorkspaceChanges: vi.fn().mockResolvedValue(mockChanges),
      readWorkspaceFileDiff: readWorkspaceFileDiffSpy,
      readWorkspaceDiffFileContents: readWorkspaceDiffFileContentsSpy,
      clearCache: clearCacheSpy,
      stageWorkspaceChanges: vi.fn(),
      stageAllWorkspaceChanges: vi.fn(),
      unstageWorkspaceChanges: vi.fn(),
      discardWorkspaceChanges: vi.fn(),
      commitWorkspaceChanges: vi.fn(),
    }),
  };
});

describe('DiffsView Component Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('en');
    resetDiffCommentsStoreForTests();
    resetExtensionSharedBusForTests();
    consumePendingDiffPreview();
    useWorkspaceGitSpy.mockReset();
    useWorkspaceGitSpy.mockImplementation(defaultWorkspaceGitState);
    readWorkspaceFileDiffSpy.mockReset();
    readWorkspaceFileDiffSpy.mockResolvedValue(mockFileDiff);
    readWorkspaceDiffFileContentsSpy.mockReset();
    readWorkspaceDiffFileContentsSpy.mockResolvedValue({ oldContent: null, newContent: null });
    clearCacheSpy.mockReset();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders top commit bar with draft message and commit buttons', () => {
    render(<DiffsView workspaceId="ws-test" />);

    expect(screen.getByPlaceholderText(/Commit message/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Commit$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Stage all$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Unstage all$/i })).toBeInTheDocument();
  });

  it('renders filter pills and file cards', async () => {
    render(<DiffsView workspaceId="ws-test" />);

    expect(screen.getByRole('button', { name: /^All/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Staged/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Unstaged/ })).toBeInTheDocument();

    expect(screen.getAllByText('index.html').length).toBeGreaterThan(0);
    expect(screen.getAllByText('main.ts').length).toBeGreaterThan(0);
  });

  it('toggles file tree navigation panel when clicked', () => {
    render(<DiffsView workspaceId="ws-test" />);

    const treeToggle = screen.getByLabelText(/file tree/i);
    expect(treeToggle).toBeInTheDocument();

    // Default open
    expect(screen.getByPlaceholderText('Filter files…')).toBeInTheDocument();

    // Toggle close
    fireEvent.click(treeToggle);
    expect(screen.queryByPlaceholderText('Filter files…')).not.toBeInTheDocument();

    // Toggle open again
    fireEvent.click(treeToggle);
    expect(screen.getByPlaceholderText('Filter files…')).toBeInTheDocument();
  });

  it('toggles word wrap mode and updates button state', () => {
    render(<DiffsView workspaceId="ws-test" />);

    const wrapToggle = screen.getByLabelText(/line wrapping/i);
    expect(wrapToggle).toBeInTheDocument();

    fireEvent.click(wrapToggle);
    expect(localStorage.getItem('kite.diffs.wordwrap.v1')).toBe('false');
  });

  it('renders stepper navigation with file counter and allows selecting files in focused mode', () => {
    localStorage.setItem('kite.diffs.viewmode.v1', 'focused');
    render(<DiffsView workspaceId="ws-test" />);

    // In focused mode with multiple files, the stepper is rendered
    expect(screen.getByLabelText('Previous file')).toBeInTheDocument();
    expect(screen.getByLabelText('Next file')).toBeInTheDocument();
    expect(screen.getByText(/1 of 2/i)).toBeInTheDocument();

    const selector = screen.getByLabelText('Jump to file');
    expect(selector).toBeInTheDocument();
    fireEvent.change(selector, { target: { value: 'src/main.ts' } });
  });

  it('starts stream mode with all diff cards collapsed by default', () => {
    render(<DiffsView workspaceId="ws-test" />);

    // Both cards exist in the stream
    const cards = screen.getAllByRole('article');
    expect(cards.length).toBe(2);

    // Diffs should not be visible initially because cards start collapsed
    expect(screen.queryByText('<title>New Clean Diff</title>')).not.toBeInTheDocument();

    // Chevrons should have collapsed aria-label
    const chevrons = screen.getAllByLabelText('Expand');
    expect(chevrons.length).toBe(2);
  });

  it('expands a diff card when clicked and collapses it when clicked again', async () => {
    const { container } = render(<DiffsView workspaceId="ws-test" />);

    // Initially collapsed
    expect(container.querySelectorAll('diffs-container')).toHaveLength(0);

    // Click on index.html chevron to expand
    const chevrons = screen.getAllByLabelText('Expand');
    fireEvent.click(chevrons[0]);

    // Now diff content appears inside Shadow DOM
    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );

    // Click again to collapse
    const collapseChevron = screen.getByLabelText('Collapse');
    fireEvent.click(collapseChevron);
    expect(container.querySelectorAll('diffs-container')).toHaveLength(0);
  });

  it('toggles all diff cards using Expand all files / Collapse all files', async () => {
    const { container } = render(<DiffsView workspaceId="ws-test" />);

    // Initially all collapsed
    const toggleBtn = screen.getByLabelText('Expand all files');
    expect(toggleBtn).toBeInTheDocument();

    // Click Expand all
    fireEvent.click(toggleBtn);

    // Now diff content for both files is loaded
    await waitFor(() => {
      const texts = getShadowCodeTexts(container).filter((t) =>
        t.includes('<title>New Clean Diff</title>')
      );
      expect(texts.length).toBe(2);
    });
    expect(screen.getByLabelText('Collapse all files')).toBeInTheDocument();

    // Click Collapse all
    fireEvent.click(screen.getByLabelText('Collapse all files'));
    expect(container.querySelectorAll('diffs-container')).toHaveLength(0);
    expect(screen.getByLabelText('Expand all files')).toBeInTheDocument();
  });

  it('expands file card when selected from file tree in stream mode', async () => {
    const { container } = render(<DiffsView workspaceId="ws-test" />);

    // Initially collapsed
    expect(container.querySelectorAll('diffs-container')).toHaveLength(0);

    // In file tree, click on main.ts
    const treeItems = screen.getAllByRole('button', { name: /main\.ts/i });
    fireEvent.click(treeItems[0]);

    // Now diff content for that file is loaded and rendered
    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );
  });

  it('opens authentic ui-menu overflow dropdown when narrow and handles selection and Escape', () => {
    let resizeCallback: (entries: Array<{ contentRect: { width: number } }>) => void = () => {};
    class MockResizeObserver {
      constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) {
        resizeCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    render(<DiffsView workspaceId="ws-test" />);

    // Trigger narrow width (< 500px)
    fireEvent(window, new Event('resize'));
    // Use act to flush state update from ResizeObserver callback
    act(() => {
      resizeCallback([{ contentRect: { width: 380 } }]);
    });

    const moreBtn = screen.getByLabelText(/diff display options/i);
    expect(moreBtn).toBeInTheDocument();

    // Click to open menu
    fireEvent.click(moreBtn);

    const menu = screen.getByRole('menu', { name: /diff display options/i });
    expect(menu).toHaveClass('diffs-overflow-menu');
    expect(screen.getByText('Diff options')).toBeInTheDocument();
    expect(screen.getByText('Focused')).toBeInTheDocument();
    expect(screen.getByText('Stream (All files)')).toBeInTheDocument();
    expect(screen.getByText('Unified (Stacked)')).toBeInTheDocument();
    expect(screen.getByText('Split (Side by side)')).toBeInTheDocument();
    expect(screen.getByText('Wrap lines')).toBeInTheDocument();

    // Verify icons inside menu rows
    const menuRows = menu.querySelectorAll('.ui-menu__row');
    expect(menuRows.length).toBeGreaterThanOrEqual(5);
    menuRows.forEach((row) => {
      expect(row.querySelector('.ui-menu__icon')).toBeInTheDocument();
      expect(row.querySelector('.ui-menu__row-title')).toBeInTheDocument();
    });

    vi.useFakeTimers();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('menu', { name: /diff display options/i })).toHaveClass('diffs-pop-out');
    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS);
    });
    expect(screen.queryByRole('menu', { name: /diff display options/i })).not.toBeInTheDocument();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders workspace folder picker and switches workspaces on click', () => {
    const onSelect = vi.fn();
    const workspaces = [
      { id: 'ws-1', name: 'Frontend App', displayName: 'Frontend App' },
      { id: 'ws-2', name: 'Backend API', displayName: 'Backend API' },
    ];

    render(
      <DiffsView
        workspaceId="ws-1"
        workspaces={workspaces}
        onSelectWorkspace={onSelect}
      />
    );

    const folderBtn = screen.getByRole('button', { name: /Folder, Frontend App/i });
    expect(folderBtn).toBeInTheDocument();

    // Click to open menu
    fireEvent.click(folderBtn);
    expect(screen.getByRole('menu', { name: /Select workspace folder/i })).toBeInTheDocument();
    expect(screen.getByText('Backend API')).toBeInTheDocument();

    // Select second workspace
    fireEvent.click(screen.getByText('Backend API'));
    expect(onSelect).toHaveBeenCalledWith('ws-2');
    expect(localStorage.getItem('kite.selectedWorkspaceId')).toBe('ws-2');
  });

  it('auto-selects first workspace when workspaceId is null', () => {
    const onSelect = vi.fn();
    const workspaces = [
      { id: 'ws-auto', name: 'Auto Project', displayName: 'Auto Project' },
    ];

    render(
      <DiffsView
        workspaceId={null}
        workspaces={workspaces}
        onSelectWorkspace={onSelect}
      />
    );

    expect(onSelect).toHaveBeenCalledWith('ws-auto');
    expect(screen.getByText('Auto Project')).toBeInTheDocument();
  });

  it('focuses and expands turn files when opened via openDiffsInRightDock and allows showing all', async () => {
    openDiffsInRightDock({
      workspaceId: 'ws-test',
      workspaceName: 'kite',
      focusPaths: ['C:\\Users\\PC\\Desktop\\Proyectos\\kite\\index.html'],
    });

    const { container } = render(<DiffsView workspaceId="ws-test" />);

    expect(screen.getByText('Showing 1 change from thread')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(1);
    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );

    fireEvent.click(screen.getByRole('button', { name: /Show all \(2\)/i }));
    expect(screen.queryByText('Showing 1 change from thread')).not.toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });

  it('retains pending focus across initial empty render and React StrictMode while gitChanges loads asynchronously', async () => {
    let resolveLoad!: (value: WorkspaceChanges) => void;
    const pendingLoad = new Promise<WorkspaceChanges>((resolve) => {
      resolveLoad = resolve;
    });

    useWorkspaceGitSpy.mockImplementation(() => {
      const [gitChanges, setGitChanges] = useState<WorkspaceChanges | null>(null);
      const [gitLoading, setGitLoading] = useState(false);
      const refreshGit = useCallback(async () => {
        setGitLoading(true);
        const result = await pendingLoad;
        setGitChanges(result);
        setGitLoading(false);
      }, []);

      return {
        ...defaultWorkspaceGitState(),
        gitChanges,
        gitLoading,
        refreshGit,
      };
    });

    openDiffsInRightDock({
      workspaceId: 'ws-test',
      workspaceName: 'kite',
      focusPaths: ['Proyectos/kite/index.html'],
      selectedPath: 'Proyectos/kite/index.html',
    });

    const { container } = render(
      <StrictMode>
        <DiffsView workspaceId="ws-test" />
      </StrictMode>
    );

    expect(screen.getByText('Reading workspace git status…')).toBeInTheDocument();

    await act(async () => {
      resolveLoad(mockChanges);
      await pendingLoad;
    });

    await waitFor(() => {
      expect(screen.getByText('Showing 1 change from thread')).toBeInTheDocument();
    });
    expect(screen.getAllByRole('article')).toHaveLength(1);
    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );
  });

  it('waits for refreshGit before clearing focus when a newly changed file arrives asynchronously while mounted', async () => {
    const initialChanges: WorkspaceChanges = {
      ...mockChanges,
      files: [mockChanges.files[0]],
    };
    let resolveRefresh!: (value: WorkspaceChanges) => void;
    const pendingRefresh = new Promise<WorkspaceChanges>((resolve) => {
      resolveRefresh = resolve;
    });

    useWorkspaceGitSpy.mockImplementation(() => {
      const [gitChanges, setGitChanges] = useState<WorkspaceChanges | null>(initialChanges);
      const [gitLoading, setGitLoading] = useState(false);
      const refreshGit = useCallback(async () => {
        setGitLoading(true);
        const result = await pendingRefresh;
        setGitChanges(result);
        setGitLoading(false);
      }, []);

      return {
        ...defaultWorkspaceGitState(),
        gitChanges,
        gitLoading,
        refreshGit,
      };
    });

    const { container } = render(<DiffsView workspaceId="ws-test" />);
    expect(screen.getAllByRole('article')).toHaveLength(1);

    act(() => {
      openDiffsInRightDock({
        workspaceId: 'ws-test',
        workspaceName: 'kite',
        focusPaths: ['Proyectos/kite/src/main.ts'],
        selectedPath: 'Proyectos/kite/src/main.ts',
      });
    });

    await act(async () => {
      resolveRefresh(mockChanges);
      await pendingRefresh;
    });

    await waitFor(() => {
      expect(screen.getByText('Showing 1 change from thread')).toBeInTheDocument();
    });
    const articles = screen.getAllByRole('article');
    expect(articles).toHaveLength(1);
    expect(articles[0]).toHaveAttribute('id', 'diff-file-src%2Fmain.ts');
    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );
  });

  it('supports Ignore whitespace, Hide test files, collapsible folder tree, total +X -Y stat, and path copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    useWorkspaceGitSpy.mockImplementation(() => ({
      ...defaultWorkspaceGitState(),
      gitChanges: {
        ...mockChanges,
        files: [
          ...mockChanges.files,
          {
            path: 'src/components/Diffs.test.tsx',
            status: 'modified',
            oldPath: null,
            staged: false,
            unstaged: true,
          },
        ],
      },
    }));

    render(<DiffsView workspaceId="ws-test" />);

    // Collapsible folder node hides nested main.ts and restores it on re-expand
    const treeAside = screen.getByLabelText('Modified files navigation');
    const srcFolderBtn = within(treeAside).getByRole('button', { name: 'src' });
    expect(within(treeAside).getByRole('button', { name: /main\.ts/i })).toBeInTheDocument();
    fireEvent.click(srcFolderBtn);
    expect(within(treeAside).queryByRole('button', { name: /main\.ts/i })).not.toBeInTheDocument();
    fireEvent.click(srcFolderBtn);
    expect(within(treeAside).getByRole('button', { name: /main\.ts/i })).toBeInTheDocument();

    // Hide test files hides *.test.tsx
    expect(within(treeAside).getByText('Diffs.test.tsx')).toBeInTheDocument();
    const hideTestsBtn = screen.getByRole('button', { name: /Hide test files/i });
    fireEvent.click(hideTestsBtn);
    expect(localStorage.getItem('kite.diffs.hidetests.v1')).toBe('true');
    expect(within(treeAside).queryByText('Diffs.test.tsx')).not.toBeInTheDocument();

    // Ignore whitespace toggle persists
    const ignoreWsBtn = screen.getByRole('button', { name: /Ignore whitespace changes/i });
    fireEvent.click(ignoreWsBtn);
    expect(localStorage.getItem('kite.diffs.ignorews.v1')).toBe('true');

    // Expand cards and verify toolbar total +X -Y badge updates
    fireEvent.click(screen.getByLabelText('Expand all files'));
    await waitFor(() => {
      const totalBadge = screen.getByTitle('Total additions and deletions across shown files');
      expect(totalBadge).toHaveTextContent('+2');
      expect(totalBadge).toHaveTextContent('-2');
    });

    // Click-to-copy path button copies file path
    const copyBtns = screen.getAllByRole('button', { name: /Copy path /i });
    fireEvent.click(copyBtns[0]);
    expect(writeText).toHaveBeenCalledWith('index.html');
  });

  it('hides whitespace-only hunks inside viewer when Ignore whitespace is enabled', () => {
    const wsOnlyDiff: DiffData = {
      truncated: false,
      lines: [
        { kind: 'meta', oldNumber: null, newNumber: null, text: 'diff --git a/index.html b/index.html' },
        { kind: 'hunk', oldNumber: null, newNumber: null, text: '@@ -1,1 +1,1 @@' },
        { kind: 'removed', oldNumber: 1, newNumber: null, text: '  const a = 1;' },
        { kind: 'added', oldNumber: null, newNumber: 1, text: '    const a = 1;' },
      ],
    };

    localStorage.setItem('kite.diffs.viewmode.v1', 'focused');
    localStorage.setItem('kite.diffs.ignorews.v1', 'true');
    useWorkspaceGitSpy.mockImplementation(() => ({
      ...defaultWorkspaceGitState(),
      diffData: wsOnlyDiff,
    }));

    render(<DiffsView workspaceId="ws-test" />);
    expect(
      screen.getByText('Only whitespace or indentation changes in this file.')
    ).toBeInTheDocument();
  });

  it('clears cache and re-fetches card diffs when clicking Refresh changes', async () => {
    const refreshedDiff: DiffData = {
      truncated: false,
      lines: [
        { kind: 'meta', oldNumber: null, newNumber: null, text: 'diff --git a/index.html b/index.html' },
        { kind: 'hunk', oldNumber: null, newNumber: null, text: '@@ -1,2 +1,2 @@' },
        { kind: 'context', oldNumber: 1, newNumber: 1, text: '<!DOCTYPE html>' },
        { kind: 'removed', oldNumber: 2, newNumber: null, text: '<title>Old</title>' },
        { kind: 'added', oldNumber: null, newNumber: 2, text: '<title>Refreshed Diff Content</title>' },
      ],
    };

    const { container } = render(<DiffsView workspaceId="ws-test" />);
    fireEvent.click(screen.getByLabelText('Expand all files'));

    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );
    const callsBeforeRefresh = readWorkspaceFileDiffSpy.mock.calls.length;
    expect(callsBeforeRefresh).toBeGreaterThanOrEqual(2);

    readWorkspaceFileDiffSpy.mockResolvedValue(refreshedDiff);
    fireEvent.click(screen.getByRole('button', { name: /Refresh changes/i }));

    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(readWorkspaceFileDiffSpy.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
      const texts = getShadowCodeTexts(container);
      expect(texts.some((t) => t.includes('<title>Refreshed Diff Content</title>'))).toBe(true);
    });
  });

  it('switches toolbar filters, file tree labels, and copy path buttons live between en and es', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(<DiffsView workspaceId="ws-test" />);

    expect(screen.getByRole('button', { name: /^All/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Staged/ })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Filter files…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy path index.html' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: /^Todos/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Preparados/ })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Filtrar archivos…')).toBeInTheDocument();
    const copyEsBtn = screen.getByRole('button', { name: 'Copiar ruta index.html' });
    expect(copyEsBtn).toHaveAttribute('title', 'Copiar ruta: index.html');

    fireEvent.click(copyEsBtn);
    expect(writeText).toHaveBeenCalledWith('index.html');
    expect(screen.getByRole('button', { name: 'Copiado index.html' })).toHaveAttribute(
      'title',
      'Copiado index.html'
    );

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: /^All/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copied index.html' })).toBeInTheDocument();
  });

  it('reveals gutter + button on line hover, saves inline comments, and batches them via bottom review bar', async () => {
    localStorage.setItem('kite.diffs.viewmode.v1', 'focused');
    const dispatched: DiffPromptDispatchDetail[] = [];
    const onPrompt = (ev: Event) => {
      dispatched.push((ev as CustomEvent<DiffPromptDispatchDetail>).detail);
    };
    window.addEventListener('kite:insert-prompt', onPrompt);

    try {
      const { container } = render(<DiffsView workspaceId="ws-test" />);

      let lineEl: HTMLElement | null = null;
      await waitFor(
        () => {
          const shadowRoot = container.querySelector('diffs-container')?.shadowRoot;
          lineEl = shadowRoot?.querySelector<HTMLElement>('[data-line="2"]') ?? null;
          expect(lineEl).not.toBeNull();
        },
        { timeout: 5000 }
      );

      // Hover diff line in Shadow DOM -> reveals 20px + button
      fireEvent.mouseOver(lineEl!);
      const addBtn = await screen.findByTestId('diff-gutter-comment-btn');
      fireEvent.click(addBtn);

      // Inline composer opens; Enter saves draft
      const textarea = screen.getByTestId('diff-inline-composer-input');
      fireEvent.change(textarea, { target: { value: 'Ensure title reflects active workspace.' } });
      fireEvent.keyDown(textarea, { key: 'Enter' });

      // Saved inline Studio comment card appears + bottom review bar appears
      expect(screen.getByTestId('diff-inline-comment-2')).toBeInTheDocument();
      expect(screen.getByText('Ensure title reflects active workspace.')).toBeInTheDocument();
      expect(screen.getByTestId('diffs-comment-bar')).toBeInTheDocument();
      expect(screen.getByText('1 line comment queued')).toBeInTheDocument();

      // Insert into prompt (submit: false) keeps queue
      fireEvent.click(screen.getByTestId('diffs-comment-bar-insert'));
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].source).toBe('diff-inline-comments');
      expect(dispatched[0].submit).toBe(false);
      expect(dispatched[0].text).toContain('Ensure title reflects active workspace.');

      // Edit inline comment
      fireEvent.click(screen.getByLabelText('Edit comment on line 2'));
      const editInput = screen.getByTestId('diff-inline-edit-input');
      fireEvent.change(editInput, { target: { value: 'Updated review note.' } });
      fireEvent.keyDown(editInput, { key: 'Enter' });
      expect(screen.getByText('Updated review note.')).toBeInTheDocument();

      // Send to agent (submit: true) dispatches and clears queue
      fireEvent.click(screen.getByTestId('diffs-comment-bar-send'));
      expect(dispatched).toHaveLength(2);
      expect(dispatched[1].submit).toBe(true);
      expect(dispatched[1].text).toContain('Updated review note.');
      expect(screen.queryByTestId('diffs-comment-bar')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener('kite:insert-prompt', onPrompt);
    }
  });

  it('clears queued comments when Clear is clicked on the review bar', () => {
    addDiffComment('ws-test', {
      filePath: 'index.html',
      lineNumber: 2,
      side: 'new',
      linePreview: '<title>New Clean Diff</title>',
      body: 'Quick note',
    });

    render(<DiffsView workspaceId="ws-test" />);
    expect(screen.getByText('1 line comment queued')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('diffs-comment-bar-clear'));
    expect(screen.queryByTestId('diffs-comment-bar')).not.toBeInTheDocument();
  });

  it('renders and dismisses handoff banner from extensionSharedBus diffs.requested-patch', async () => {
    setShared(DIFFS_REQUESTED_PATCH_KEY, {
      title: 'PR #42: Code Studio inline comments',
      filePath: 'index.html',
      prNumber: 42,
      commitHash: 'a6d5a79abcdef',
      patch: [
        'diff --git a/index.html b/index.html',
        '--- a/index.html',
        '+++ b/index.html',
        '@@ -1,2 +1,2 @@',
        ' <!DOCTYPE html>',
        '-<title>Old</title>',
        '+<title>Handoff Patch Title</title>',
      ].join('\n'),
    });

    render(<DiffsView workspaceId="ws-test" />);

    const banner = screen.getByTestId('diffs-handoff-banner');
    expect(banner).toBeInTheDocument();
    expect(screen.getByText(/PR #42: Code Studio inline comments/i)).toBeInTheDocument();
    expect(screen.getByText('a6d5a79')).toBeInTheDocument();

    // Dismissing clears the banner
    fireEvent.click(screen.getByLabelText('Dismiss handoff banner'));
    expect(screen.queryByTestId('diffs-handoff-banner')).not.toBeInTheDocument();
  });

  it('prevents workbench or occluded DiffsView instances from stealing RightDock focus requests', async () => {
    render(
      <>
        <DiffsView workspaceId="ws-test" surfaceRole="workbench" />
        <DiffsView workspaceId="ws-test" surfaceRole="right-dock" isOccluded />
      </>
    );

    act(() => {
      openDiffsInRightDock({
        workspaceId: 'ws-test',
        workspaceName: 'kite',
        focusPaths: ['C:\\Users\\PC\\Desktop\\Proyectos\\kite\\src\\main.ts'],
        selectedPath: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite\\src\\main.ts',
      });
    });

    // Neither workbench nor occluded RightDock should have consumed the pending request
    expect(screen.queryByText('Showing 1 change from thread')).not.toBeInTheDocument();

    // Now the real visible RightDock DiffsView mounts and receives + expands the request
    const { container } = render(<DiffsView workspaceId="ws-test" surfaceRole="right-dock" />);
    expect(screen.getByText('Showing 1 change from thread')).toBeInTheDocument();
    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );
  });

  it('shows a dismissible notice when focused thread files have no uncommitted git changes', () => {
    openDiffsInRightDock({
      workspaceId: 'ws-test',
      workspaceName: 'kite',
      focusPaths: ['C:\\Users\\PC\\Desktop\\Proyectos\\kite\\already-committed.ts'],
    });

    render(<DiffsView workspaceId="ws-test" />);
    expect(screen.getByTestId('diffs-turn-focus-notice')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Dismiss notice'));
    expect(screen.queryByTestId('diffs-turn-focus-notice')).not.toBeInTheDocument();
  });

  it('focuses and auto-expands the target file when rendered with initialFocusPath (Workbench)', async () => {
    const { container } = render(
      <DiffsView
        workspaceId="ws-test"
        surfaceRole="workbench"
        initialFocusPath="src/main.ts"
        initialFilter="staged"
      />
    );

    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );
    const expandedCard = container.querySelector('article[data-path="src/main.ts"]');
    expect(expandedCard?.querySelector('diffs-container')).not.toBeNull();
  });

  it('keeps expanded DiffFileCard mounted (stale-while-revalidate) during refresh instead of flashing spinner', async () => {
    let resolveSecondFetch!: (value: DiffData) => void;
    const secondFetch = new Promise<DiffData>((resolve) => {
      resolveSecondFetch = resolve;
    });

    const { container } = render(<DiffsView workspaceId="ws-test" />);
    fireEvent.click(screen.getAllByLabelText('Expand')[0]);

    await waitFor(
      () => {
        const texts = getShadowCodeTexts(container);
        expect(texts.some((t) => t.includes('<title>New Clean Diff</title>'))).toBe(true);
      },
      { timeout: 5000 }
    );

    // Trigger refresh while second fetch is still pending — card must NOT unmount diffs-container or show spinner
    readWorkspaceFileDiffSpy.mockReturnValueOnce(secondFetch);
    fireEvent.click(screen.getByRole('button', { name: /Refresh changes/i }));

    expect(container.querySelectorAll('diffs-container')).toHaveLength(1);
    expect(screen.queryByText('Loading diff…')).not.toBeInTheDocument();

    await act(async () => {
      resolveSecondFetch({
        ...mockFileDiff,
        lines: [
          ...mockFileDiff.lines.slice(0, 4),
          { kind: 'added', oldNumber: null, newNumber: 2, text: '<title>Updated Smoothly</title>' },
        ],
      });
      await secondFetch;
    });

    await waitFor(() => {
      const texts = getShadowCodeTexts(container);
      expect(texts.some((t) => t.includes('<title>Updated Smoothly</title>'))).toBe(true);
    });
  });

  it('marks collapsed vs expanded DiffFileCard state via data-collapsed and isolates commit typing from parent state', async () => {
    const handleCommit = vi.fn();
    const setCommitDraft = vi.fn();
    useWorkspaceGitSpy.mockImplementation(() => ({
      ...defaultWorkspaceGitState(),
      commitDraft: '',
      setCommitDraft,
      handleCommit,
    }));

    const { container } = render(<DiffsView workspaceId="ws-test" />);
    const cards = container.querySelectorAll('article.diff-file-card');
    expect(cards[0]).toHaveAttribute('data-collapsed', 'true');

    fireEvent.click(screen.getByLabelText('Expand all files'));
    expect(cards[0]).toHaveAttribute('data-collapsed', 'false');

    // Expand commit drawer first when empty draft starts collapsed, or type directly if open
    const commitToggle = screen.queryByTestId('diffs-commit-drawer-toggle');
    if (commitToggle) {
      fireEvent.click(commitToggle);
    }
    const textarea = screen.getByPlaceholderText(/Commit message/i);
    fireEvent.change(textarea, { target: { value: 'perf: keep diffs buttery smooth' } });
    // Typing must stay local to DiffsCommitBar without re-rendering DiffsView via setCommitDraft
    expect(setCommitDraft).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^Commit$/i }));
    expect(handleCommit).toHaveBeenCalledWith('perf: keep diffs buttery smooth', false);
  });

  it('uses review-first layout: collapses commit textarea by default when draft is empty and auto-collapses file tree on narrow docks (<640px)', () => {
    let resizeCallback: (entries: Array<{ contentRect: { width: number } }>) => void = () => {};
    class MockResizeObserver {
      constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) {
        resizeCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    useWorkspaceGitSpy.mockImplementation(() => ({
      ...defaultWorkspaceGitState(),
      commitDraft: '',
    }));

    try {
      const { container } = render(<DiffsView workspaceId="ws-test" surfaceRole="right-dock" />);

      // Commit drawer starts collapsed when draft is empty & no write error
      expect(screen.queryByPlaceholderText(/Commit message/i)).not.toBeInTheDocument();
      const drawerToggle = screen.getByTestId('diffs-commit-drawer-toggle');
      expect(drawerToggle).toHaveAttribute('aria-expanded', 'false');

      // Clicking drawer toggle expands commit composer cleanly
      fireEvent.click(drawerToggle);
      expect(screen.getByPlaceholderText(/Commit message/i)).toBeInTheDocument();
      expect(drawerToggle).toHaveAttribute('aria-expanded', 'true');

      // Narrow dock (< 640px) auto-collapses DiffFileTree so diffs get full width
      act(() => {
        resizeCallback([{ contentRect: { width: 440 } }]);
      });
      expect(screen.queryByPlaceholderText('Filter files…')).not.toBeInTheDocument();

      // Re-opening file tree in narrow dock renders it as an overlay drawer without crushing diffs
      fireEvent.click(screen.getByLabelText(/file tree/i));
      expect(screen.getByPlaceholderText('Filter files…')).toBeInTheDocument();
      expect(container.querySelector('.diffs-file-tree--overlay')).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('DiffCodeViewer Component Tests', () => {
  it('renders unified mode with a single gutter and no raw git meta headers', async () => {
    const { container } = render(
      <DiffCodeViewer diff={mockFileDiff} layout="unified" wordWrap={true} />
    );

    await waitFor(() => {
      const shadowRoot = container.querySelector('diffs-container')?.shadowRoot;
      expect(shadowRoot?.querySelector('[data-diff-type="single"]')).toBeTruthy();
      expect(shadowRoot?.querySelectorAll('[data-gutter]').length).toBe(1);
      const codeText = shadowRoot?.querySelector('[data-code]')?.textContent ?? '';
      expect(codeText).not.toContain('diff --git');
      expect(codeText).toContain('<title>Old</title>');
      expect(codeText).toContain('<title>New Clean Diff</title>');
    });
  });

  it('renders split side-by-side mode properly paired', async () => {
    const { container } = render(
      <DiffCodeViewer diff={mockFileDiff} layout="split" wordWrap={false} />
    );

    await waitFor(() => {
      const shadowRoot = container.querySelector('diffs-container')?.shadowRoot;
      expect(shadowRoot?.querySelector('[data-diff-type="split"]')).toBeTruthy();
      expect(shadowRoot?.querySelectorAll('[data-code]').length).toBe(2);
      const codeText = getShadowCodeTexts(container).join('\n');
      expect(codeText).toContain('<title>Old</title>');
      expect(codeText).toContain('<title>New Clean Diff</title>');
    });
  });
});
