import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  FILE_ACTION_MENU_EVENT,
  OPEN_RIGHT_DOCK_FILE_EVENT,
  WORKBENCH_OPEN_FILE_EVENT,
  openFileInRightDock,
  type FilePreviewRequest,
  type WorkbenchOpenFileRequest,
} from '../../lib/filePreviewNav';
import { FileActionMenuHost } from './FileActionMenuHost';

const ipcMocks = vi.hoisted(() => ({
  revealFile: vi.fn(async () => undefined),
  openFileDefault: vi.fn(async () => undefined),
  startLocalHtmlPreview: vi.fn(async () => ({
    sessionId: 'html-sess-1',
    url: 'http://127.0.0.1:44444/__kite_preview/tok/index.html',
    entryFile: 'C:/proj/index.html',
    rootDir: 'C:/proj',
    port: 44444,
  })),
  invokeCommand: vi.fn<() => Promise<unknown>>(async () => null),
  isTauri: false,
}));

const navMocks = vi.hoisted(() => ({
  openBrowserInRightDock: vi.fn(),
}));

vi.mock('../../lib/ipc', () => ({
  revealFile: ipcMocks.revealFile,
  openFileDefault: ipcMocks.openFileDefault,
  startLocalHtmlPreview: ipcMocks.startLocalHtmlPreview,
  invokeCommand: ipcMocks.invokeCommand,
  isTauriEnvironment: () => ipcMocks.isTauri,
}));

vi.mock('../../lib/terminalLinkNav', () => ({
  openBrowserInRightDock: navMocks.openBrowserInRightDock,
}));

describe('FileActionMenuHost', () => {
  afterEach(() => {
    cleanup();
    ipcMocks.revealFile.mockClear();
    ipcMocks.openFileDefault.mockClear();
    ipcMocks.startLocalHtmlPreview.mockClear();
    navMocks.openBrowserInRightDock.mockClear();
    ipcMocks.invokeCommand.mockReset();
    ipcMocks.invokeCommand.mockResolvedValue(null);
    ipcMocks.isTauri = false;
  });

  it('opens a 3-action menu from openFileInRightDock and routes Open file to split beside thread', () => {
    const opened: WorkbenchOpenFileRequest[] = [];
    const onWorkbenchOpen = (e: Event) => {
      e.preventDefault();
      opened.push((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    try {
      render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);

      act(() => {
        openFileInRightDock({ candidate: 'src/App.tsx', line: 12 });
      });

      expect(screen.getByTestId('file-action-menu')).toBeInTheDocument();
      expect(screen.getByTestId('file-action-open')).toBeInTheDocument();
      expect(screen.getByTestId('file-action-reveal')).toBeInTheDocument();
      expect(screen.getByTestId('file-action-default-app')).toBeInTheDocument();
      expect(opened).toHaveLength(0);

      fireEvent.click(screen.getByTestId('file-action-open'));
      expect(screen.queryByTestId('file-action-menu')).toBeNull();
      expect(opened).toEqual([
        expect.objectContaining({
          path: 'src/App.tsx',
          line: 12,
          workspaceId: 'ws-1',
          splitBesideThread: true,
        }),
      ]);
    } finally {
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    }
  });

  it('dispatches revealFile and openFileDefault for relative and absolute paths and closes on Escape', () => {
    render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent(FILE_ACTION_MENU_EVENT, {
          detail: { candidate: 'docs/guide.md', workspaceId: 'ws-2' },
          cancelable: true,
        }),
      );
    });
    fireEvent.click(screen.getByTestId('file-action-reveal'));
    expect(ipcMocks.revealFile).toHaveBeenCalledWith({
      workspaceId: 'ws-2',
      relativePath: 'docs/guide.md',
    });

    act(() => {
      openFileInRightDock({ candidate: 'C:/tmp/shot.png' });
    });
    fireEvent.click(screen.getByTestId('file-action-default-app'));
    expect(ipcMocks.openFileDefault).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      path: 'C:/tmp/shot.png',
    });

    act(() => {
      openFileInRightDock({ candidate: 'src/index.ts' });
    });
    expect(screen.getByTestId('file-action-menu')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('file-action-menu')).toBeNull();
  });

  it('normalizes file:/// URIs with #L anchors for header, revealFile, openFileDefault, and Open file', () => {
    const opened: WorkbenchOpenFileRequest[] = [];
    const onWorkbenchOpen = (e: Event) => {
      e.preventDefault();
      opened.push((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    try {
      render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);
      const rawUri = 'file:///C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts#L188';
      const cleanPath = 'C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts';

      act(() => {
        openFileInRightDock({ candidate: rawUri });
      });

      expect(screen.getByText('turnPolling.ts')).toBeInTheDocument();
      expect(screen.getByText(cleanPath)).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('file-action-reveal'));
      expect(ipcMocks.revealFile).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        path: cleanPath,
      });

      act(() => {
        window.dispatchEvent(
          new CustomEvent(FILE_ACTION_MENU_EVENT, {
            detail: { candidate: rawUri },
            cancelable: true,
          }),
        );
      });
      fireEvent.click(screen.getByTestId('file-action-default-app'));
      expect(ipcMocks.openFileDefault).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        path: cleanPath,
      });

      act(() => {
        window.dispatchEvent(
          new CustomEvent(FILE_ACTION_MENU_EVENT, {
            detail: { candidate: rawUri },
            cancelable: true,
          }),
        );
      });
      fireEvent.click(screen.getByTestId('file-action-open'));
      expect(opened).toEqual([
        expect.objectContaining({
          path: cleanPath,
          line: 188,
          workspaceId: 'ws-1',
          splitBesideThread: true,
        }),
      ]);
    } finally {
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    }
  });

  it('renders folder actions (Open folder without default app) and routes folders to Files tree', () => {
    const folderEvents: FilePreviewRequest[] = [];
    const workbenchOpened: WorkbenchOpenFileRequest[] = [];
    const onFolderOpen = (e: Event) => {
      folderEvents.push((e as CustomEvent<FilePreviewRequest>).detail);
    };
    const onWorkbenchOpen = (e: Event) => {
      e.preventDefault();
      workbenchOpened.push((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onFolderOpen);
    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    try {
      render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);

      act(() => {
        openFileInRightDock({
          candidate: 'src/components/views',
          workspaceId: 'ws-1',
          isDirectory: true,
        });
      });

      const menu = screen.getByTestId('file-action-menu');
      expect(menu).toHaveAttribute('data-path-kind', 'folder');
      expect(screen.getByTestId('file-action-open')).toHaveTextContent('Open folder');
      expect(screen.getByTestId('file-action-reveal')).toBeInTheDocument();
      expect(screen.queryByTestId('file-action-default-app')).toBeNull();

      fireEvent.click(screen.getByTestId('file-action-open'));
      expect(workbenchOpened).toHaveLength(0);
      expect(folderEvents).toEqual([
        expect.objectContaining({
          candidate: 'src/components/views',
          workspaceId: 'ws-1',
          isDirectory: true,
          collapseTree: false,
        }),
      ]);
    } finally {
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onFolderOpen);
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    }
  });

  it('keeps the menu open and surfaces an alert when revealFile rejects', async () => {
    ipcMocks.revealFile.mockRejectedValueOnce(new Error('Target folder not found'));
    render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);

    act(() => {
      openFileInRightDock({ candidate: 'missing/path.ts' });
    });
    fireEvent.click(screen.getByTestId('file-action-reveal'));

    const alert = await screen.findByTestId('file-action-error');
    expect(alert).toHaveTextContent('Target folder not found');
    expect(screen.getByTestId('file-action-menu')).toBeInTheDocument();
  });

  it('probes resolve_file_link even when isDirectory hint is set, correcting misclassified files and resolving canonical folder paths', async () => {
    ipcMocks.isTauri = true;
    const folderEvents: FilePreviewRequest[] = [];
    const onFolderOpen = (e: Event) => {
      folderEvents.push((e as CustomEvent<FilePreviewRequest>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onFolderOpen);
    try {
      render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);

      // Case 1: Heuristic wrongly flagged an extensionless binary/script as directory -> filesystem corrects to file
      ipcMocks.invokeCommand.mockResolvedValueOnce({
        workspaceId: 'ws-1',
        resourceId: 'res-1',
        entryId: 'e-1',
        kind: 'file',
        relativePath: 'src-tauri/bin/kite',
        displayName: 'kite',
      });
      act(() => {
        openFileInRightDock({
          candidate: 'src-tauri/bin/kite',
          workspaceId: 'ws-1',
          isDirectory: true,
        });
      });

      const defaultAppBtn = await screen.findByTestId('file-action-default-app');
      expect(defaultAppBtn).toBeInTheDocument();
      expect(screen.getByTestId('file-action-menu')).toHaveAttribute('data-path-kind', 'file');
      expect(screen.getByTestId('file-action-open')).toHaveTextContent('Open file');

      fireEvent.keyDown(window, { key: 'Escape' });

      // Case 2: Suffix folder hint resolves to canonical relativePath + workspaceId and forwards both on Open folder
      ipcMocks.invokeCommand.mockResolvedValueOnce({
        workspaceId: 'ws-2',
        resourceId: 'res-2',
        entryId: 'e-2',
        kind: 'directory',
        relativePath: 'src/components/views',
        displayName: 'views',
      });
      act(() => {
        openFileInRightDock({
          candidate: 'components/views',
          workspaceId: 'ws-1',
          isDirectory: true,
        });
      });

      await act(async () => {
        await Promise.resolve();
      });
      fireEvent.click(screen.getByTestId('file-action-open'));
      expect(folderEvents).toEqual([
        expect.objectContaining({
          candidate: 'src/components/views',
          workspaceId: 'ws-2',
          isDirectory: true,
        }),
      ]);
    } finally {
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onFolderOpen);
    }
  });

  it('offers Preview HTML, Open in Kite Browser, and View source for .html files', async () => {
    ipcMocks.isTauri = true;
    const opened: WorkbenchOpenFileRequest[] = [];
    const onWorkbenchOpen = (e: Event) => {
      e.preventDefault();
      opened.push((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    try {
      render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);

      act(() => {
        openFileInRightDock({ candidate: 'designs/agents-v2.html', workspaceId: 'ws-1' });
      });

      expect(screen.getByTestId('file-action-preview-html')).toBeInTheDocument();
      expect(screen.getByTestId('file-action-open-browser')).toBeInTheDocument();
      expect(screen.getByTestId('file-action-open-source')).toBeInTheDocument();
      expect(screen.getByTestId('file-action-reveal')).toBeInTheDocument();
      expect(screen.getByTestId('file-action-default-app')).toBeInTheDocument();
      expect(screen.queryByTestId('file-action-open')).toBeNull();

      // View source passes preview: false
      fireEvent.click(screen.getByTestId('file-action-open-source'));
      expect(opened).toEqual([
        expect.objectContaining({
          path: 'designs/agents-v2.html',
          preview: false,
          workspaceId: 'ws-1',
        }),
      ]);

      // Preview HTML passes preview: true
      act(() => {
        openFileInRightDock({ candidate: 'designs/agents-v2.html', workspaceId: 'ws-1' });
      });
      fireEvent.click(screen.getByTestId('file-action-preview-html'));
      expect(opened[1]).toEqual(
        expect.objectContaining({
          path: 'designs/agents-v2.html',
          preview: true,
        }),
      );

      // Open in Kite Browser starts ephemeral local server and navigates RightDock/Workbench browser
      act(() => {
        openFileInRightDock({ candidate: 'designs/agents-v2.html', workspaceId: 'ws-1' });
      });
      fireEvent.click(screen.getByTestId('file-action-open-browser'));
      await act(async () => {
        await Promise.resolve();
      });
      expect(ipcMocks.startLocalHtmlPreview).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        relativePath: 'designs/agents-v2.html',
      });
      expect(navMocks.openBrowserInRightDock).toHaveBeenCalledWith({
        url: 'http://127.0.0.1:44444/__kite_preview/tok/index.html',
        workspaceId: 'ws-1',
      });
    } finally {
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbenchOpen);
    }
  });

  it('copies the path from both the clickable header (with inline feedback) and the Copy path menu item', () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(<FileActionMenuHost defaultWorkspaceId="ws-1" />);
    const extPath = 'C:/Users/PC/Desktop/Proyectos/kite-mobile/dist/KiteRemote-v0.7.7-b36.apk';

    act(() => {
      openFileInRightDock({ candidate: extPath, workspaceId: 'ws-1' });
    });

    const headerPathBtn = screen.getByTestId('file-action-header-path');
    fireEvent.click(headerPathBtn);
    expect(writeText).toHaveBeenCalledWith(extPath);
    expect(headerPathBtn).toHaveAttribute('data-copied', 'true');
    expect(headerPathBtn).toHaveTextContent('Copied');
    expect(screen.getByTestId('file-action-menu')).toBeInTheDocument();

    writeText.mockClear();
    fireEvent.click(screen.getByTestId('file-action-copy-path'));
    expect(writeText).toHaveBeenCalledWith(extPath);
    expect(screen.queryByTestId('file-action-menu')).toBeNull();
  });
});
