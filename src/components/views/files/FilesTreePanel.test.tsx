import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FilesTreePanel } from './FilesTreePanel';
import type { FilesEntry } from '../../../types';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

describe('FilesTreePanel Tests', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  const rootEntry: FilesEntry = {
    entryId: 'root',
    displayName: 'my-project',
    kind: 'directory',
  };

  it('renders root children and subfolders properly', () => {
    const folderChildren = new Map<string, FilesEntry[]>([
      [
        'root',
        [
          { entryId: 'f-1', displayName: 'src', kind: 'directory' },
          { entryId: 'f-2', displayName: 'README.md', kind: 'file', byteSize: 120 },
        ],
      ],
    ]);

    render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root'])}
        loadingFolders={new Set()}
        activeFileId={null}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
      />
    );

    expect(screen.getByText('src')).toBeInTheDocument();
    expect(screen.getByText('README.md')).toBeInTheDocument();
  });

  it('safely handles recursive/cyclic folder structures without exceeding call stack', () => {
    // Simulate a cyclic bug where folder-1 has folder-1 as a child and is expanded
    const folderChildren = new Map<string, FilesEntry[]>([
      [
        'root',
        [
          { entryId: 'cycle-folder', displayName: 'cyclic', kind: 'directory' },
        ],
      ],
      [
        'cycle-folder',
        [
          { entryId: 'cycle-folder', displayName: 'cyclic', kind: 'directory' },
          { entryId: 'root', displayName: 'my-project', kind: 'directory' },
        ],
      ],
    ]);

    expect(() => {
      render(
        <FilesTreePanel
          rootEntry={rootEntry}
          folderChildren={folderChildren}
          expandedFolders={new Set(['root', 'cycle-folder'])}
          loadingFolders={new Set()}
          activeFileId={null}
          currentWsId="ws-1"
          resourceId="res-1"
          loading={false}
          treeWidth={240}
          onToggleFolder={vi.fn()}
          onOpenFile={vi.fn()}
          onSplitterPointerDown={vi.fn()}
        />
      );
    }).not.toThrow();

    expect(screen.getAllByText('cyclic').length).toBeGreaterThanOrEqual(1);
  });

  it('triggers onOpenDefaultApp when double-clicking a file', () => {
    const folderChildren = new Map<string, FilesEntry[]>([
      [
        'root',
        [
          { entryId: 'f-video', displayName: 'demo.mp4', kind: 'file' },
        ],
      ],
    ]);

    const onOpenDefaultApp = vi.fn();

    render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root'])}
        loadingFolders={new Set()}
        activeFileId={null}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
        onOpenDefaultApp={onOpenDefaultApp}
      />
    );

    const fileBtn = screen.getByText('demo.mp4').closest('button')!;
    fireEvent.doubleClick(fileBtn);

    expect(onOpenDefaultApp).toHaveBeenCalledWith('demo.mp4');
  });

  it('opens context menu on right click with Reveal in File Explorer and Open with Default App', () => {
    const folderChildren = new Map<string, FilesEntry[]>([
      [
        'root',
        [
          { entryId: 'f-video', displayName: 'presentation.mov', kind: 'file' },
        ],
      ],
    ]);

    const onRevealFile = vi.fn();
    const onOpenDefaultApp = vi.fn();

    render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root'])}
        loadingFolders={new Set()}
        activeFileId={null}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
        onRevealFile={onRevealFile}
        onOpenDefaultApp={onOpenDefaultApp}
      />
    );

    const fileBtn = screen.getByText('presentation.mov').closest('button')!;
    fireEvent.contextMenu(fileBtn, { clientX: 100, clientY: 200 });

    // Menu header should show file name and subtitle
    expect(screen.getAllByText('presentation.mov').length).toBeGreaterThanOrEqual(2);

    // Menu options
    const revealOption = screen.getByText(/reveal in file explorer|reveal in finder|open in file manager/i);
    expect(revealOption).toBeInTheDocument();
    fireEvent.click(revealOption);
    expect(onRevealFile).toHaveBeenCalledWith('presentation.mov');

    // Reopen menu to test Open with Default App
    fireEvent.contextMenu(fileBtn, { clientX: 100, clientY: 200 });
    const openDefaultAppOption = screen.getByText('Open with Default App');
    expect(openDefaultAppOption).toBeInTheDocument();
    fireEvent.click(openDefaultAppOption);
    expect(onOpenDefaultApp).toHaveBeenCalledWith('presentation.mov');
  });

  it('sorts directories before files alphabetically and filters tree entries', () => {
    const folderChildren = new Map<string, FilesEntry[]>([
      [
        'root',
        [
          { entryId: 'f-z', displayName: 'zebra.ts', kind: 'file' },
          { entryId: 'd-b', displayName: 'beta', kind: 'directory' },
          { entryId: 'f-a', displayName: 'alpha.ts', kind: 'file' },
          { entryId: 'd-a', displayName: 'assets', kind: 'directory' },
        ],
      ],
      [
        'd-a',
        [
          { entryId: 'f-clip', displayName: 'intro.mp4', kind: 'file', byteSize: 4096 },
        ],
      ],
    ]);

    const { container } = render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root'])}
        loadingFolders={new Set()}
        activeFileId={null}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
      />
    );

    const renderedNames = Array.from(container.querySelectorAll('.files-tree-name')).map(
      (el) => el.textContent
    );
    expect(renderedNames).toEqual(['assets', 'beta', 'alpha.ts', 'zebra.ts']);

    const filterInput = screen.getByRole('textbox', { name: 'Filter files' });
    fireEvent.change(filterInput, { target: { value: 'intro' } });

    expect(screen.getByText('assets')).toBeInTheDocument();
    expect(screen.getByText('intro.mp4')).toBeInTheDocument();
    expect(screen.queryByText('zebra.ts')).not.toBeInTheDocument();

    fireEvent.change(filterInput, { target: { value: 'does-not-exist' } });
    expect(screen.getByText('No matching files')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    expect(screen.getByText('zebra.ts')).toBeInTheDocument();
  });

  it('supports inline create, rename, and confirmed delete actions', async () => {
    const folderChildren = new Map<string, FilesEntry[]>([
      [
        'root',
        [
          { entryId: 'f-1', displayName: 'notes.md', kind: 'file' },
        ],
      ],
    ]);
    const onCreateEntry = vi.fn().mockResolvedValue(undefined);
    const onRenameEntry = vi.fn().mockResolvedValue(undefined);
    const onDeleteEntry = vi.fn().mockResolvedValue(undefined);

    render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root'])}
        loadingFolders={new Set()}
        activeFileId={null}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
        onCreateEntry={onCreateEntry}
        onRenameEntry={onRenameEntry}
        onDeleteEntry={onDeleteEntry}
      />
    );

    // Inline create new file
    fireEvent.click(screen.getByRole('button', { name: 'New file' }));
    const createInput = screen.getByRole('textbox', { name: 'New file name' });
    fireEvent.change(createInput, { target: { value: 'hello.ts' } });
    fireEvent.submit(createInput.closest('form')!);
    await waitFor(() => {
      expect(onCreateEntry).toHaveBeenCalledWith('root', '', 'hello.ts', 'file');
      expect(screen.queryByRole('textbox', { name: 'New file name' })).not.toBeInTheDocument();
    });

    // Context menu -> Rename
    const fileBtn = screen.getByText('notes.md').closest('button')!;
    fireEvent.contextMenu(fileBtn, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByText('Rename'));
    const renameInput = screen.getByRole('textbox', { name: 'Rename notes.md' });
    fireEvent.change(renameInput, { target: { value: 'readme.md' } });
    fireEvent.submit(renameInput.closest('form')!);
    await waitFor(() => {
      expect(onRenameEntry).toHaveBeenCalledWith(
        { entryId: 'f-1', displayName: 'notes.md', kind: 'file' },
        'notes.md',
        'readme.md'
      );
      expect(screen.queryByRole('textbox', { name: 'Rename notes.md' })).not.toBeInTheDocument();
    });

    // Context menu -> Delete with inline confirmation
    const fileBtnAgain = screen.getByText('notes.md').closest('button')!;
    fireEvent.contextMenu(fileBtnAgain, { clientX: 80, clientY: 120 });
    fireEvent.click(screen.getByText('Delete'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(onDeleteEntry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(onDeleteEntry).toHaveBeenCalledWith('f-1', 'notes.md', 'notes.md');
    });
  });

  it('clears stale filter, highlights, and scrolls target folder into view on folder reveal', () => {
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    const folderChildren = new Map<string, FilesEntry[]>([
      ['root', [{ entryId: 'd-src', displayName: 'src', kind: 'directory' }]],
      ['d-src', [{ entryId: 'd-views', displayName: 'views', kind: 'directory' }]],
      ['d-views', [{ entryId: 'f-1', displayName: 'FilesView.tsx', kind: 'file' }]],
    ]);

    const { rerender } = render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root', 'd-src', 'd-views'])}
        loadingFolders={new Set()}
        activeFileId="f-other"
        activeFolderEntryId="d-src"
        activeFolderPath="src"
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
      />
    );

    const filterInput = screen.getByRole('textbox', { name: 'Filter files' }) as HTMLInputElement;
    fireEvent.change(filterInput, { target: { value: 'nonexistent' } });
    expect(screen.getByText('No matching files')).toBeInTheDocument();

    rerender(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root', 'd-src', 'd-views'])}
        loadingFolders={new Set()}
        activeFileId="f-other"
        activeFolderEntryId="d-views"
        activeFolderPath="src/views"
        folderRevealTarget={{ entryId: 'd-views', nonce: 1 }}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
      />
    );

    expect(filterInput.value).toBe('');
    const viewsBtn = screen.getByText('views').closest('button')!;
    expect(viewsBtn).toHaveClass('files-tree-row--folder-focused');
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('switches filter placeholder, action tooltips, and empty notices live between en and es', () => {
    render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={new Map([['root', []]])}
        expandedFolders={new Set(['root'])}
        loadingFolders={new Set()}
        activeFileId={null}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
        onCreateEntry={vi.fn()}
      />
    );

    expect(screen.getByPlaceholderText('Filter files…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New file' })).toBeInTheDocument();
    expect(screen.getByText('Empty')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByPlaceholderText('Filtrar archivos…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nuevo archivo' })).toBeInTheDocument();
    expect(screen.getByText('Vacío')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByPlaceholderText('Filter files…')).toBeInTheDocument();
  });

  it('allows dragging folders and files with relativePath and kind metadata for chat mentions', () => {
    const folderChildren = new Map<string, FilesEntry[]>([
      ['root', [{ entryId: 'd-src', displayName: 'src', kind: 'directory' }]],
      [
        'd-src',
        [
          { entryId: 'd-views', displayName: 'views', kind: 'directory' },
          { entryId: 'f-app', displayName: 'App.tsx', kind: 'file' },
        ],
      ],
    ]);

    render(
      <FilesTreePanel
        rootEntry={rootEntry}
        folderChildren={folderChildren}
        expandedFolders={new Set(['root', 'd-src'])}
        loadingFolders={new Set()}
        activeFileId={null}
        currentWsId="ws-1"
        resourceId="res-1"
        loading={false}
        treeWidth={240}
        onToggleFolder={vi.fn()}
        onOpenFile={vi.fn()}
        onSplitterPointerDown={vi.fn()}
      />
    );

    const viewsBtn = screen.getByText('views').closest('button')!;
    expect(viewsBtn).toHaveAttribute('draggable', 'true');
    const setData = vi.fn();
    fireEvent.dragStart(viewsBtn, {
      dataTransfer: { setData, effectAllowed: '' },
    });
    expect(setData).toHaveBeenCalledWith(
      'application/x-kite-files-entry',
      JSON.stringify({
        workspaceId: 'ws-1',
        resourceId: 'res-1',
        entryId: 'd-views',
        relativePath: 'src/views',
        kind: 'directory',
        name: 'views',
      })
    );
  });
});
