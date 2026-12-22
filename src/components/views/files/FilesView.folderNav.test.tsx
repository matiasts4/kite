import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FilesView } from '../FilesView';
import { openFileInRightDock, consumePendingFilePreview } from '../../../lib/filePreviewNav';
import * as ipc from '../../../lib/ipc';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
  revealFile: vi.fn(),
  openFileDefault: vi.fn(),
  readFilesMediaInfo: vi.fn(),
  buildMediaProtocolUrl: vi.fn((p: string) => `http://kite-media.localhost/${encodeURIComponent(p)}`),
  createFilesEntry: vi.fn(),
  renameFilesEntry: vi.fn(),
  deleteFilesEntry: vi.fn(),
  addWorkspace: vi.fn(),
}));

vi.mock('./gitTypes', () => ({
  createWorkspaceGitService: () => ({
    readWorkspaceChanges: vi.fn().mockResolvedValue({ isRepo: false, files: [] }),
    readWorkspaceDiff: vi.fn().mockResolvedValue(null),
    clearCache: vi.fn(),
  }),
  getWorkspaceChangesSignature: () => '',
  formatUpstreamDistance: () => '',
}));

describe('FilesView folder navigation and tree visibility preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
    consumePendingFilePreview();
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  function setupMockFileSystem() {
    const dirMap: Record<string, Array<{ entryId: string; displayName: string; kind: 'file' | 'directory' }>> = {
      'root-id': [
        { entryId: 'dir-assets', displayName: 'assets', kind: 'directory' },
        { entryId: 'dir-docs', displayName: 'docs', kind: 'directory' },
        { entryId: 'dir-src', displayName: 'src', kind: 'directory' },
      ],
      'dir-assets': [
        { entryId: 'file-hero', displayName: 'hero.png', kind: 'file' },
      ],
      'dir-docs': [
        { entryId: 'file-guide', displayName: 'guide.md', kind: 'file' },
      ],
      'dir-src': [
        { entryId: 'dir-views', displayName: 'views', kind: 'directory' },
      ],
      'dir-views': [
        { entryId: 'file-view', displayName: 'FilesView.tsx', kind: 'file' },
      ],
    };

    const invokeMock = vi.mocked(ipc.invokeCommand);
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'ensure_files_resource') {
        return {
          schemaVersion: 1,
          resourceId: 'res-1',
          root: { entryId: 'root-id', displayName: 'kite', kind: 'directory' },
        };
      }
      if (command === 'list_files_directory') {
        const parentId = String(args?.parentEntryId ?? args?.entryId ?? 'root-id');
        return {
          schemaVersion: 1,
          resourceId: 'res-1',
          entries: dirMap[parentId] ?? [],
        };
      }
      if (command === 'resolve_file_link') {
        const candidate = String(args?.candidate ?? '');
        if (candidate === 'src/views' || candidate === 'src/views/') {
          return {
            schemaVersion: 1,
            workspaceId: 'ws-1',
            resourceId: 'res-1',
            entryId: 'dir-views',
            kind: 'directory',
            relativePath: 'src/views',
            displayName: 'views',
          };
        }
        if (candidate === 'docs/guide.md') {
          return {
            schemaVersion: 1,
            workspaceId: 'ws-1',
            resourceId: 'res-1',
            entryId: 'file-guide',
            kind: 'file',
            relativePath: 'docs/guide.md',
            displayName: 'guide.md',
            byteSize: 64,
          };
        }
        if (candidate === 'assets/hero.png') {
          return {
            schemaVersion: 1,
            workspaceId: 'ws-1',
            resourceId: 'res-1',
            entryId: 'file-hero',
            kind: 'file',
            relativePath: 'assets/hero.png',
            displayName: 'hero.png',
            byteSize: 1024,
          };
        }
        throw new Error(`Unresolved candidate in test: ${candidate}`);
      }
      if (command === 'read_files_text') {
        return {
          schemaVersion: 1,
          resourceId: 'res-1',
          entryId: 'file-guide',
          revision: 'a'.repeat(64),
          encoding: 'utf8',
          lineEnding: 'lf',
          editable: true,
          text: '# Guide\n\nInspect ![Hero Image](../assets/hero.png) right here.',
        };
      }
      if (command === 'set_app_menu_state') {
        return undefined;
      }
      return {};
    });

    vi.mocked(ipc.readFilesMediaInfo).mockResolvedValue({
      schemaVersion: 1,
      resourceId: 'res-1',
      entryId: 'file-hero',
      displayName: 'hero.png',
      kind: 'image',
      mime: 'image/png',
      byteSize: 1024,
      protocolPath: 'res-1/file-hero/hero.png',
    });
  }

  it('keeps the left file tree visible when clicking a relative image link inside a markdown preview', async () => {
    setupMockFileSystem();

    const { container } = render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    const docsRow = await screen.findByText('docs');
    fireEvent.click(docsRow);

    const guideRow = await screen.findByText('guide.md');
    fireEvent.click(guideRow);

    const imgLink = await screen.findByRole('img', { name: 'Hero Image' });
    expect(container.querySelector('.files-tree-panel')).toBeInTheDocument();

    fireEvent.click(imgLink);

    await screen.findByTestId('files-image-preview');
    // Left file tree must remain visible (never auto-collapsed)
    expect(container.querySelector('.files-tree-panel')).toBeInTheDocument();
  });

  it('reveals, expands, and focuses a nested folder in Files when navigating from chat even if tree was hidden', async () => {
    setupMockFileSystem();

    const { container } = render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    // Open a file first, then manually hide the tree
    const docsRow = await screen.findByText('docs');
    fireEvent.click(docsRow);
    const guideRow = await screen.findByText('guide.md');
    fireEvent.click(guideRow);
    await screen.findByRole('img', { name: 'Hero Image' });

    const toggleTreeBtn = screen.getByRole('button', { name: 'Hide file tree' });
    fireEvent.click(toggleTreeBtn);
    expect(container.querySelector('.files-tree-panel')).not.toBeInTheDocument();

    // Trigger folder link navigation from chat
    act(() => {
      openFileInRightDock({
        candidate: 'src/views',
        workspaceId: 'ws-1',
      });
    });

    // Tree reopens, expands src -> views, reveals FilesView.tsx inside views, and highlights views
    await waitFor(() => {
      expect(container.querySelector('.files-tree-panel')).toBeInTheDocument();
      expect(screen.getByText('FilesView.tsx')).toBeInTheDocument();
    });
    const viewsBtn = screen.getByText('views').closest('button')!;
    expect(viewsBtn).toHaveClass('files-tree-row--folder-focused');
    // Open file tab stays intact
    expect(screen.getByTestId('files-unified-header')).toHaveTextContent('guide.md');
  });

  it('coordinates pending mount-time folder navigation with delayed initWorkspaceFiles without wiping expansion', async () => {
    setupMockFileSystem();
    const baseImpl = vi.mocked(ipc.invokeCommand).getMockImplementation()!;
    let firstRootList = true;
    vi.mocked(ipc.invokeCommand).mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'list_files_directory' && firstRootList && (args?.parentEntryId === 'root-id' || args?.entryId === 'root-id')) {
        firstRootList = false;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return baseImpl(command, args);
    });

    // Queue folder navigation BEFORE FilesView mounts (simulates clicking folder in Chat when RightDock Files wasn't mounted yet)
    openFileInRightDock({
      candidate: 'src/views/',
      workspaceId: 'ws-1',
    });

    const { container } = render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    await waitFor(() => {
      expect(container.querySelector('.files-tree-panel')).toBeInTheDocument();
      expect(screen.getByText('FilesView.tsx')).toBeInTheDocument();
    });
    const viewsTreeRow = container.querySelector('.files-tree-row[data-relative-path="src/views"]');
    expect(viewsTreeRow).toHaveClass('files-tree-row--folder-focused');
    expect(screen.getByRole('navigation', { name: 'Breadcrumbs' })).toHaveTextContent('views');
  });

  it('restores the left file tree when closing the last open file tab after manual collapse', async () => {
    setupMockFileSystem();

    const { container } = render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    const docsRow = await screen.findByText('docs');
    fireEvent.click(docsRow);
    const guideRow = await screen.findByText('guide.md');
    fireEvent.click(guideRow);
    await screen.findByRole('img', { name: 'Hero Image' });

    fireEvent.click(screen.getByRole('button', { name: 'Hide file tree' }));
    expect(container.querySelector('.files-tree-panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close guide.md' }));
    await waitFor(() => {
      expect(container.querySelector('.files-tree-panel')).toBeInTheDocument();
    });
  });

  it('supports Back and Forward navigation between a markdown file opened from chat and an image clicked inside it', async () => {
    setupMockFileSystem();

    const { container } = render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    // Wait for workspace init
    await screen.findByText('docs');

    // Simulate clicking a .md link in Chat -> focused mode (tree collapses for file links)
    act(() => {
      openFileInRightDock({
        candidate: 'docs/guide.md',
        workspaceId: 'ws-1',
      });
    });

    const imgLink = await screen.findByRole('img', { name: 'Hero Image' });
    expect(container.querySelector('.files-tree-panel')).not.toBeInTheDocument();

    const header = screen.getByTestId('files-unified-header');
    const toolbar = container.querySelector('.files-toolbar')!;
    const backBtn = screen.getByRole('button', { name: 'Back' });
    const forwardBtn = screen.getByRole('button', { name: 'Forward' });
    expect(header.contains(backBtn)).toBe(true);
    expect(header.contains(forwardBtn)).toBe(true);
    expect(toolbar.contains(backBtn)).toBe(false);
    expect(backBtn).toBeDisabled();
    expect(forwardBtn).toBeDisabled();

    // Click image link inside .md -> opens image in focused mode and enables Back
    fireEvent.click(imgLink);
    await screen.findByTestId('files-image-preview');
    expect(container.querySelector('.files-tree-panel')).not.toBeInTheDocument();
    expect(backBtn).not.toBeDisabled();
    expect(backBtn).toHaveAttribute('title', 'Back to guide.md (Alt+Left)');
    expect(forwardBtn).toBeDisabled();

    // Click Back -> returns immediately to guide.md and enables Forward
    fireEvent.click(backBtn);
    await screen.findByRole('img', { name: 'Hero Image' });
    expect(backBtn).toBeDisabled();
    expect(forwardBtn).not.toBeDisabled();
    expect(forwardBtn).toHaveAttribute('title', 'Forward to hero.png (Alt+Right)');

    // Click Forward -> returns to hero.png
    fireEvent.click(forwardBtn);
    await screen.findByTestId('files-image-preview');
    expect(backBtn).not.toBeDisabled();

    // Alt+ArrowLeft keyboard shortcut also navigates back to guide.md
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    await screen.findByRole('img', { name: 'Hero Image' });
  });

  it('updates FilesView toolbar and empty state live when switching between en and es', async () => {
    setupMockFileSystem();

    render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    await screen.findByText('docs');
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    expect(screen.getByText('Select a file from the explorer to view or edit')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: 'Atrás' })).toBeInTheDocument();
    expect(
      screen.getByText('Selecciona un archivo del explorador para ver o editar')
    ).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
  });

  it('consumes pending preview on live folder event, centers focused folder row, and clears folder focus when opening a file later', async () => {
    setupMockFileSystem();
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const { container } = render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    await screen.findByText('docs');

    act(() => {
      openFileInRightDock({
        candidate: 'src/views',
        workspaceId: 'ws-1',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('FilesView.tsx')).toBeInTheDocument();
    });

    const viewsRow = container.querySelector('.files-tree-row[data-relative-path="src/views"]')!;
    expect(viewsRow).toHaveClass('files-tree-row--folder-focused');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' });
    // Pending preview slot must already be consumed so re-renders never replay it
    expect(consumePendingFilePreview()).toBeNull();

    // Opening a file clears the previous folder focus highlight
    fireEvent.click(screen.getByText('docs'));
    const guideRow = await screen.findByText('guide.md');
    fireEvent.click(guideRow);
    await screen.findByRole('img', { name: 'Hero Image' });
    expect(viewsRow).not.toHaveClass('files-tree-row--folder-focused');
  });

  it('fast-paths switching to an already-open file without calling resolve_file_link again', async () => {
    setupMockFileSystem();

    render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    await screen.findByText('docs');

    act(() => {
      openFileInRightDock({ candidate: 'docs/guide.md', workspaceId: 'ws-1' });
    });
    const imgLink = await screen.findByRole('img', { name: 'Hero Image' });

    fireEvent.click(imgLink);
    await screen.findByTestId('files-image-preview');

    const invokeMock = vi.mocked(ipc.invokeCommand);
    const resolveCallsBefore = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === 'resolve_file_link'
    ).length;

    // Re-opening guide.md via dock event hits already-open fast path (0 extra resolve_file_link IPC calls)
    act(() => {
      openFileInRightDock({ candidate: 'docs/guide.md', workspaceId: 'ws-1' });
    });
    await screen.findByRole('img', { name: 'Hero Image' });

    const resolveCallsAfter = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === 'resolve_file_link'
    ).length;
    expect(resolveCallsAfter).toBe(resolveCallsBefore);
  });

  it('ignores stale slow file resolution when the user opens a newer file first', async () => {
    setupMockFileSystem();
    const baseImpl = vi.mocked(ipc.invokeCommand).getMockImplementation()!;
    let releaseSlowGuide!: () => void;
    const slowGuidePromise = new Promise<void>((resolve) => {
      releaseSlowGuide = resolve;
    });

    vi.mocked(ipc.invokeCommand).mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'resolve_file_link' && args?.candidate === 'docs/guide.md') {
        await slowGuidePromise;
      }
      return baseImpl(command, args);
    });

    render(
      <FilesView
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    await screen.findByText('docs');

    // Trigger slow guide.md first, then immediately open fast hero.png
    act(() => {
      openFileInRightDock({ candidate: 'docs/guide.md', workspaceId: 'ws-1' });
    });
    act(() => {
      openFileInRightDock({ candidate: 'assets/hero.png', workspaceId: 'ws-1' });
    });

    await screen.findByTestId('files-image-preview');

    // Now release the earlier slow guide.md response; hero.png must stay active.
    await act(async () => {
      releaseSlowGuide();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId('files-image-preview')).toBeInTheDocument();
    });
    expect(screen.getByTestId('files-unified-header')).toHaveTextContent('hero.png');
  });

  it('updates tree width via DOM+rAF during splitter drag and commits persisted dock state only once on pointerup', async () => {
    setupMockFileSystem();
    const dockScopeMod = await import('../../dock/dockScopeStore');
    const updateSpy = vi.spyOn(dockScopeMod, 'updateDockScopeFiles');

    const { container } = render(
      <FilesView
        scopeKey="thread:splitter-perf"
        workspaceId="ws-1"
        workspaceName="kite"
        workspaces={[{ id: 'ws-1', name: 'kite' }]}
      />
    );

    await screen.findByText('docs');
    const treePanel = container.querySelector('.files-tree-panel') as HTMLElement;
    const splitter = container.querySelector('.files-splitter') as HTMLElement;
    expect(treePanel).toBeTruthy();
    expect(splitter).toBeTruthy();

    updateSpy.mockClear();

    fireEvent.pointerDown(splitter, { button: 0, clientX: 210, pointerId: 1 });
    for (let i = 1; i <= 10; i += 1) {
      fireEvent.pointerMove(window, { clientX: 210 + i * 10 });
    }

    // Must NOT persist/re-render FilesView state on intermediate pointermove events
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.pointerUp(window);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1);
    });
    expect(treePanel.style.width).toBe('310px');
    updateSpy.mockRestore();
  });

  it('keeps RightDock focused on the tree without rendering CodeEditorPane when Center Workbench claims file opens', async () => {
    setupMockFileSystem();

    const claimedPaths: string[] = [];
    const onWorkbenchOpen = (e: Event) => {
      const custom = e as CustomEvent<{ path: string }>;
      claimedPaths.push(custom.detail.path);
      e.preventDefault();
    };
    window.addEventListener('kite:workbench-open-file', onWorkbenchOpen);

    try {
      const { container } = render(
        <div data-testid="app-browser-sidebar">
          <FilesView
            workspaceId="ws-1"
            workspaceName="kite"
            workspaces={[{ id: 'ws-1', name: 'kite' }]}
          />
        </div>
      );

      const docsRow = await screen.findByText('docs');
      expect(container.querySelector('.files-tree-panel')).toBeInTheDocument();
      expect(container.querySelector('.files-main')).not.toBeInTheDocument();

      fireEvent.click(docsRow);
      const guideRow = await screen.findByText('guide.md');
      fireEvent.click(guideRow);

      expect(claimedPaths).toEqual(['docs/guide.md']);
      expect(container.querySelector('.files-tree-panel')).toBeInTheDocument();
      expect(container.querySelector('.files-main')).not.toBeInTheDocument();
      expect(screen.queryByTestId('files-unified-header')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener('kite:workbench-open-file', onWorkbenchOpen);
    }
  });
});
