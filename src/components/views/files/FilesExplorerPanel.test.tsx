import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FilesExplorerPanel } from './FilesExplorerPanel';
import { resetFilesExplorerCacheForTest } from './filesExplorerCache';
import type { FilePreviewRequest, WorkbenchActiveFileInfo } from '../../../lib/filePreviewNav';

const mockEnsureFilesResource = vi.fn();
const mockListFilesDirectory = vi.fn();
const mockListWorkspaceEntries = vi.fn();
const mockOpenFileInCenterWorkbench = vi.fn();
const mockReadWorkspaceChanges = vi.fn();
let mockActiveWorkbenchFile: WorkbenchActiveFileInfo = { workspaceId: null, path: null };
let mockPendingPreviewRequest: FilePreviewRequest | null = null;

vi.mock('../../../lib/ipc/files', () => ({
  ensureFilesResource: (...args: unknown[]) => mockEnsureFilesResource(...args),
  listFilesDirectory: (...args: unknown[]) => mockListFilesDirectory(...args),
  listWorkspaceEntries: (...args: unknown[]) => mockListWorkspaceEntries(...args),
  createFilesEntry: vi.fn(),
  renameFilesEntry: vi.fn(),
  deleteFilesEntry: vi.fn(),
  revealFile: vi.fn().mockResolvedValue(undefined),
  openFileDefault: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../lib/filePreviewNav', () => ({
  OPEN_RIGHT_DOCK_FILE_EVENT: 'kite:open-right-dock-file',
  WORKBENCH_ACTIVE_FILE_EVENT: 'kite:workbench-active-file',
  getActiveWorkbenchFile: () => mockActiveWorkbenchFile,
  consumePendingFilePreview: () => {
    const next = mockPendingPreviewRequest;
    mockPendingPreviewRequest = null;
    return next;
  },
  openFileInCenterWorkbench: (...args: unknown[]) => mockOpenFileInCenterWorkbench(...args),
  normalizeWorkbenchFilePath: (raw: string) =>
    raw.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, ''),
}));

vi.mock('../../../lib/workspaceEntriesCache', () => ({
  invalidateWorkspaceEntriesCache: vi.fn(),
}));

vi.mock('./gitTypes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./gitTypes')>();
  return {
    ...actual,
    createWorkspaceGitService: () => ({
      readWorkspaceChanges: (...args: unknown[]) => mockReadWorkspaceChanges(...args),
      readWorkspaceFileDiff: vi.fn(),
      stageWorkspaceChanges: vi.fn(),
      stageAllWorkspaceChanges: vi.fn(),
      unstageWorkspaceChanges: vi.fn(),
      discardWorkspaceChanges: vi.fn(),
      commitWorkspaceChanges: vi.fn(),
      pullWorkspaceChanges: vi.fn(),
      pushWorkspaceChanges: vi.fn(),
    }),
  };
});

describe('FilesExplorerPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetFilesExplorerCacheForTest();
    mockActiveWorkbenchFile = { workspaceId: null, path: null };
    mockPendingPreviewRequest = null;
    mockEnsureFilesResource.mockResolvedValue({
      resourceId: 'res-1',
      root: { entryId: 'root', displayName: 'kite', kind: 'directory' },
    });
    mockListFilesDirectory.mockResolvedValue({
      entries: [
        { entryId: 'dir-src', displayName: 'src', kind: 'directory' },
        { entryId: 'dot-env', displayName: '.env', kind: 'file', byteSize: 120 },
        { entryId: 'file-pkg', displayName: 'package.json', kind: 'file', byteSize: 2048 },
      ],
    });
    mockListWorkspaceEntries.mockResolvedValue({
      schemaVersion: 1,
      workspaceId: 'ws-1',
      topLevelFolders: ['src'],
      folders: ['src'],
      files: ['package.json', 'src/deep/needle.ts'],
      truncated: false,
    });
    mockReadWorkspaceChanges.mockResolvedValue({
      isRepo: true,
      branch: 'main',
      workspacePrefix: '',
      upstream: null,
      files: [{ path: 'package.json', status: 'modified', oldPath: null, staged: false, unstaged: true }],
    });
  });

  it('renders tree-only rows with Git status letters and routes clicks to Center Workbench', async () => {
    render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('package.json')).toBeInTheDocument();
    });

    // Git status letter renders cleanly without inline editor chrome or byteSize label
    expect(screen.getByTestId('files-explorer-git-status')).toHaveTextContent('M');
    expect(screen.queryByText(/2\.0 KB/i)).toBeNull();

    // Clicking a file opens it in Center Workbench (never renders inline editor)
    fireEvent.click(screen.getByText('package.json'));
    expect(mockOpenFileInCenterWorkbench).toHaveBeenCalledWith({
      path: 'package.json',
      workspaceId: 'ws-1',
      preview: true,
    });
  });

  it('supports dotfiles toggle and workspace-wide search via listWorkspaceEntries', async () => {
    render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('.env')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('files-explorer-more-btn'));
    fireEvent.click(screen.getByTestId('files-explorer-toggle-dotfiles'));
    expect(screen.queryByText('.env')).toBeNull();

    fireEvent.click(screen.getByTestId('files-explorer-search-toggle'));
    fireEvent.change(screen.getByTestId('files-explorer-search-input'), {
      target: { value: 'needle' },
    });

    await waitFor(() => {
      expect(screen.getByTestId('files-explorer-search-row')).toHaveTextContent('needle.ts');
    });
  });

  it('formats structured Tauri IPC errors readably (never [object Object]) and retries cleanly', async () => {
    mockEnsureFilesResource.mockRejectedValueOnce({
      code: 'files_workspace_unavailable',
      message: 'That workspace folder is unavailable.',
    });

    render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    const errBox = await screen.findByTestId('files-explorer-error');
    expect(errBox).toHaveTextContent('That workspace folder is unavailable.');
    expect(errBox.textContent).not.toContain('[object Object]');

    fireEvent.click(screen.getByTestId('files-explorer-retry'));
    await waitFor(() => {
      expect(screen.getByText('package.json')).toBeInTheDocument();
    });
  });

  it('hydrates instantly from cached snapshot on remount without cold ensureFilesResource reload', async () => {
    const first = render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('package.json')).toBeInTheDocument();
    });
    expect(mockEnsureFilesResource).toHaveBeenCalledTimes(1);

    first.unmount();

    render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    expect(screen.getByText('package.json')).toBeInTheDocument();
    expect(mockEnsureFilesResource).toHaveBeenCalledTimes(1);
  });

  it('renders indent guides, expanded/last-opened folder cues, and active-file ancestor dot', async () => {
    mockListFilesDirectory.mockImplementation(async (_ws: string, _res: string, parentId: string) => {
      if (parentId === 'root') {
        return {
          entries: [
            { entryId: 'dir-src', displayName: 'src', kind: 'directory' },
            { entryId: 'file-pkg', displayName: 'package.json', kind: 'file', byteSize: 2048 },
          ],
        };
      }
      if (parentId === 'dir-src') {
        return {
          entries: [
            { entryId: 'dir-deep', displayName: 'deep', kind: 'directory' },
          ],
        };
      }
      if (parentId === 'dir-deep') {
        return {
          entries: [
            { entryId: 'file-needle', displayName: 'needle.ts', kind: 'file', byteSize: 128 },
          ],
        };
      }
      return { entries: [] };
    });

    const first = render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('src')).toBeInTheDocument();
    });

    const srcRow = screen.getByText('src').closest('button')!;
    fireEvent.click(srcRow);
    await waitFor(() => {
      expect(screen.getByText('deep')).toBeInTheDocument();
    });
    expect(srcRow).toHaveAttribute('aria-expanded', 'true');
    expect(srcRow).toHaveAttribute('data-expanded', 'true');
    expect(srcRow).toHaveAttribute('data-last-opened', 'true');

    const deepRow = screen.getByText('deep').closest('button')!;
    expect(deepRow.querySelectorAll('.files-explorer__guide')).toHaveLength(1);
    expect(deepRow).toHaveStyle({ paddingLeft: '24px' });
    expect(srcRow.style.getPropertyValue('--row-pill-left')).toBe('0px');
    expect(deepRow.style.getPropertyValue('--row-pill-left')).toBe('18px');

    fireEvent.click(deepRow);
    await waitFor(() => {
      expect(screen.getByText('needle.ts')).toBeInTheDocument();
    });
    expect(deepRow).toHaveAttribute('data-last-opened', 'true');
    expect(srcRow).not.toHaveAttribute('data-last-opened');

    const needleRow = screen.getByText('needle.ts').closest('button')!;
    expect(needleRow.querySelectorAll('.files-explorer__guide')).toHaveLength(2);
    expect(needleRow.style.getPropertyValue('--row-pill-left')).toBe('34px');
    fireEvent.click(needleRow);

    expect(needleRow).toHaveAttribute('data-active-file', 'true');
    expect(srcRow).toHaveAttribute('data-active-ancestor', 'true');
    expect(deepRow).toHaveAttribute('data-active-ancestor', 'true');
    expect(deepRow.querySelectorAll('.files-explorer__guide--active')).toHaveLength(1);
    expect(needleRow.querySelectorAll('.files-explorer__guide--active')).toHaveLength(2);

    // Collapse src -> collapsed ancestor displays active indicator dot
    fireEvent.click(srcRow);
    expect(srcRow).toHaveAttribute('aria-expanded', 'false');
    expect(srcRow).toHaveAttribute('data-active-ancestor', 'true');
    expect(srcRow.querySelector('[data-testid="files-explorer-active-dot"]')).toBeInTheDocument();

    // Remount preserves selectedPath, active file, and last-opened folder
    first.unmount();
    render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );
    const remountedSrc = screen.getByText('src').closest('button')!;
    expect(remountedSrc).toHaveAttribute('data-active-ancestor', 'true');
    expect(remountedSrc.querySelector('[data-testid="files-explorer-active-dot"]')).toBeInTheDocument();
  });

  it('syncs with active Center Workbench file event and reveals nested file via toolbar button', async () => {
    mockListFilesDirectory.mockImplementation(async (_ws: string, _res: string, parentId: string) => {
      if (parentId === 'root') {
        return {
          entries: [
            { entryId: 'dir-src', displayName: 'src', kind: 'directory' },
            { entryId: 'file-pkg', displayName: 'package.json', kind: 'file', byteSize: 2048 },
          ],
        };
      }
      if (parentId === 'dir-src') {
        return {
          entries: [
            { entryId: 'dir-deep', displayName: 'deep', kind: 'directory' },
          ],
        };
      }
      if (parentId === 'dir-deep') {
        return {
          entries: [
            { entryId: 'file-needle', displayName: 'needle.ts', kind: 'file', byteSize: 128 },
          ],
        };
      }
      return { entries: [] };
    });

    render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('src')).toBeInTheDocument();
    });

    // Simulate active editor tab changing in Center Workbench
    mockActiveWorkbenchFile = { workspaceId: 'ws-1', path: 'src/deep/needle.ts' };
    window.dispatchEvent(
      new CustomEvent('kite:workbench-active-file', {
        detail: { workspaceId: 'ws-1', path: 'src/deep/needle.ts' },
      })
    );

    const srcRow = screen.getByText('src').closest('button')!;
    await waitFor(() => {
      expect(srcRow).toHaveAttribute('data-active-ancestor', 'true');
    });
    expect(srcRow.querySelector('[data-testid="files-explorer-active-dot"]')).toBeInTheDocument();

    // Open search first to ensure reveal clears search mode cleanly
    fireEvent.click(screen.getByTestId('files-explorer-search-toggle'));
    fireEvent.change(screen.getByTestId('files-explorer-search-input'), {
      target: { value: 'pkg' },
    });

    const revealBtn = screen.getByTestId('files-explorer-reveal-active');
    expect(revealBtn).toBeEnabled();
    fireEvent.click(revealBtn);

    await waitFor(() => {
      expect(screen.getByText('needle.ts')).toBeInTheDocument();
    });
    const needleRow = screen.getByText('needle.ts').closest('button')!;
    expect(needleRow).toHaveAttribute('data-active-file', 'true');
    expect(needleRow).toHaveAttribute('data-flashing', 'true');
    expect(screen.queryByTestId('files-explorer-search-input')).toBeNull();
  });

  it('reveals and expands folders dispatched from chat via OPEN_RIGHT_DOCK_FILE_EVENT and pending queue on cold mount', async () => {
    mockListFilesDirectory.mockImplementation(async (_ws: string, _res: string, parentId: string) => {
      if (parentId === 'root') {
        return {
          entries: [
            { entryId: 'dir-src', displayName: 'src', kind: 'directory' },
            { entryId: 'dir-docs', displayName: 'docs', kind: 'directory' },
          ],
        };
      }
      if (parentId === 'dir-src') {
        return {
          entries: [
            { entryId: 'dir-deep', displayName: 'deep', kind: 'directory' },
          ],
        };
      }
      if (parentId === 'dir-deep') {
        return {
          entries: [
            { entryId: 'file-needle', displayName: 'needle.ts', kind: 'file', byteSize: 128 },
          ],
        };
      }
      if (parentId === 'dir-docs') {
        return {
          entries: [
            { entryId: 'file-readme', displayName: 'guide.md', kind: 'file', byteSize: 64 },
          ],
        };
      }
      return { entries: [] };
    });

    // 1) Queued folder request BEFORE mount (RightDock was closed when clicking folder in chat)
    mockPendingPreviewRequest = {
      candidate: 'src/deep/',
      workspaceId: 'ws-1',
      isDirectory: true,
      collapseTree: false,
    };

    render(
      <FilesExplorerPanel
        workspaceId="ws-1"
        workspaces={[{ id: 'ws-1', displayName: 'kite' }]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('needle.ts')).toBeInTheDocument();
    });
    const deepRow = screen.getByText('deep').closest('button')!;
    expect(deepRow).toHaveAttribute('aria-expanded', 'true');
    expect(deepRow).toHaveAttribute('data-last-opened', 'true');
    expect(deepRow).toHaveAttribute('data-flashing', 'true');

    // 2) Live OPEN_RIGHT_DOCK_FILE_EVENT while already mounted switches to docs/ and expands it
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-file', {
        detail: {
          candidate: 'docs',
          workspaceId: 'ws-1',
          isDirectory: true,
          collapseTree: false,
        },
      }),
    );

    await waitFor(() => {
      expect(screen.getByText('guide.md')).toBeInTheDocument();
    });
    const docsRow = screen.getByText('docs').closest('button')!;
    expect(docsRow).toHaveAttribute('aria-expanded', 'true');
    expect(docsRow).toHaveAttribute('data-last-opened', 'true');
    expect(docsRow).toHaveAttribute('data-flashing', 'true');
  });
});
