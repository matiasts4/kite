import React, { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  openDiffInCenterWorkbench,
  openFileInCenterWorkbench,
} from '../../lib/filePreviewNav';
import { openSubagentInWorkbench } from '../../lib/subagentNav';
import {
  resetThreadViewAssociationsForTests,
  type WorkbenchStorageLike,
} from '../../lib/workbench';
import {
  ensureDockScopeTab,
  getDockScopeState,
  resetDockScopeStoreForTest,
  setDockScopeVisible,
} from '../dock/dockScopeStore';
import type { ChatThreadSummary } from '../sidebar/types';
import {
  AppWorkbenchAdapter,
  WORKBENCH_OPEN_BROWSER_EVENT,
  WORKBENCH_OPEN_DIFF_COLON_EVENT,
  WORKBENCH_OPEN_FILE_COLON_EVENT,
  WORKBENCH_OPEN_TERMINAL_EVENT,
} from './AppWorkbenchAdapter';

const { closeBrowserScopeSurfacesMock } = vi.hoisted(() => ({
  closeBrowserScopeSurfacesMock: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock('../views/browser/browserSurfaceRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../views/browser/browserSurfaceRegistry')>();
  return {
    ...actual,
    closeBrowserScopeSurfaces: (...args: unknown[]) => closeBrowserScopeSurfacesMock(...args),
  };
});

vi.mock('../../lib/ipc', () => ({
  isTauriEnvironment: () => true,
  revealFile: vi.fn(async () => undefined),
  openFileDefault: vi.fn(async () => undefined),
  invokeCommand: vi.fn(async (cmd: string, args?: { origin?: { kind?: string; workspaceId?: string }; candidate?: string; entryId?: string }) => {
    if (cmd === 'resolve_file_link') {
      const cand = args?.candidate ?? 'shot.png';
      if (cand.includes('missing-in-ws') && args?.origin?.kind === 'workspace') {
        throw new Error('outside workspace');
      }
      const name = cand.replace(/\\/g, '/').split('/').pop() || cand;
      return {
        workspaceId: args?.origin?.workspaceId ?? 'ws-1',
        resourceId: 'res-1',
        entryId: cand,
        kind: 'file',
        relativePath: cand,
        displayName: name,
        byteSize: 2048,
      };
    }
    if (cmd === 'read_files_text') {
      const path = args?.entryId ?? '';
      return {
        revision: 'rev-1',
        text: path.endsWith('.md')
          ? '# Hello Markdown'
          : path.endsWith('.csv')
            ? 'name,value\nalpha,1'
            : `// resolved ${path}`,
        encoding: 'utf-8',
        lineEnding: 'lf',
      };
    }
    if (cmd === 'read_files_preview') {
      return { mime: 'image/png', base64: 'iVBORw0KGgo=', byteSize: 2048 };
    }
    return null;
  }),
  readFilesMediaInfo: vi.fn(async () => ({
    kind: 'image',
    mime: 'image/png',
    protocolPath: 'ws-1/shot.png',
    byteSize: 2048,
  })),
  buildMediaProtocolUrl: vi.fn((path: string) => `http://kite-media.localhost/${encodeURIComponent(path)}`),
  subscribeEvent: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('../../lib/ipc/files', () => ({
  ensureFilesResource: vi.fn(async () => ({
    resourceId: 'res-1',
    root: { entryId: 'root-1' },
  })),
  listFilesDirectory: vi.fn(async () => ({
    entries: [{ entryId: 'img-1', displayName: 'shot.png', kind: 'file' }],
  })),
  readFilesMediaInfo: vi.fn(async () => ({
    kind: 'image',
    mime: 'image/png',
    protocolPath: 'ws-1/shot.png',
    byteSize: 2048,
  })),
  buildMediaProtocolUrl: vi.fn((path: string) => `http://kite-media.localhost/${encodeURIComponent(path)}`),
}));

vi.mock('../layout-composer/readWorkspaceRelativeFile', () => ({
  readWorkspaceRelativeFile: vi.fn(async (_wsId: string, path: string) => ({
    relativePath: path,
    text: path.endsWith('.md')
      ? '# Hello Markdown'
      : path.endsWith('.csv')
        ? 'name,value\nalpha,1'
        : `// mocked ${path}`,
  })),
}));

vi.mock('../views/TerminalView', () => ({
  TerminalView: (props: {
    paneId?: string;
    sessionId?: string;
    workspaceId?: string | null;
    initialEngine?: string;
    chrome?: string;
    compact?: boolean;
    isFocused?: boolean;
  }) => (
    <div
      data-testid="mock-terminal-view"
      data-pane-id={props.paneId ?? ''}
      data-session-id={props.sessionId ?? ''}
      data-workspace-id={props.workspaceId ?? ''}
      data-initial-engine={props.initialEngine ?? ''}
      data-chrome={props.chrome ?? ''}
      data-compact={String(Boolean(props.compact))}
      data-focused={String(Boolean(props.isFocused))}
    />
  ),
}));

vi.mock('../views/files/VirtualizedCodeViewer', () => ({
  VirtualizedCodeViewer: (props: { text: string; filePath?: string | null; targetLine?: number | null }) => (
    <div
      data-testid="mock-code-viewer"
      data-file-path={props.filePath ?? ''}
      data-target-line={props.targetLine == null ? '' : String(props.targetLine)}
    >
      {props.text}
    </div>
  ),
}));

vi.mock('../editor-pro/ProMarkdownSurface', () => ({
  ProMarkdownSurface: (props: { value?: string; sourcePath?: string; readOnly?: boolean }) => (
    <div
      data-testid="mock-markdown-surface"
      data-source-path={props.sourcePath ?? ''}
      data-readonly={String(Boolean(props.readOnly))}
    >
      {props.value}
    </div>
  ),
}));

vi.mock('../editor-pro/CsvTableViewer', () => ({
  CsvTableViewer: (props: { content: string; filePath?: string }) => (
    <div data-testid="mock-csv-viewer" data-file-path={props.filePath ?? ''}>
      {props.content}
    </div>
  ),
}));

vi.mock('../views/files/MediaPreviewPane', () => ({
  MediaPreviewPane: (props: { name: string; relativePath: string; media: { kind: string; src: string } }) => (
    <div
      data-testid="mock-media-preview"
      data-name={props.name}
      data-path={props.relativePath}
      data-kind={props.media.kind}
      data-src={props.media.src}
    />
  ),
}));

vi.mock('../views/diffs/DiffsView', () => ({
  DiffsView: (props: {
    workspaceId: string | null;
    surfaceRole?: string;
    initialFocusPath?: string | null;
    initialFilter?: string;
  }) => (
    <div
      data-testid="mock-diffs-view"
      data-workspace-id={props.workspaceId ?? ''}
      data-surface-role={props.surfaceRole ?? ''}
      data-initial-focus-path={props.initialFocusPath ?? ''}
      data-initial-filter={props.initialFilter ?? ''}
    />
  ),
}));

vi.mock('../views/BrowserView', () => ({
  BrowserView: (props: {
    workspaceId: string | null;
    scopeKey?: string | null;
    isOccluded?: boolean;
    requestedUrl?: string | null;
    navigationNonce?: number;
  }) => (
    <div
      data-testid="mock-browser-view"
      data-workspace-id={props.workspaceId ?? ''}
      data-scope-key={props.scopeKey ?? ''}
      data-occluded={String(Boolean(props.isOccluded))}
      data-requested-url={props.requestedUrl ?? ''}
      data-nav-nonce={props.navigationNonce != null ? String(props.navigationNonce) : ''}
    />
  ),
}));

vi.mock('../views/chat/subagents/SubagentWorkbenchSurface', () => ({
  SubagentWorkbenchSurface: (props: { threadId: string; subagentId: string; initialRole?: string | null }) => (
    <div
      data-testid="workbench-subagent-surface"
      data-thread-id={props.threadId}
      data-subagent-id={props.subagentId}
    >
      {props.initialRole}
    </div>
  ),
}));

vi.mock('../views/ChatView', () => ({
  ChatView: (props: {
    embedded?: boolean;
    ownsNewThreadRequests?: boolean;
    threadId?: string | null;
    workspaceId?: string | null;
  }) => (
    <div
      data-testid="mock-chat-view"
      data-embedded={String(Boolean(props.embedded))}
      data-owns-new={String(Boolean(props.ownsNewThreadRequests))}
      data-thread-id={props.threadId ?? ''}
      data-workspace-id={props.workspaceId ?? ''}
    />
  ),
}));

function createMemoryStorage(): WorkbenchStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

const sampleThreads: ChatThreadSummary[] = [
  { id: 't-1', title: 'Initial Plan', workspaceId: 'ws-1', provider: 'claude', status: 'idle' },
  { id: 't-2', title: 'Fix Layout', workspaceId: 'ws-1', provider: 'codex', status: 'running' },
];

const baseProps = {
  selectedWorkspaceId: 'ws-1',
  workspaces: [
    {
      id: 'ws-1',
      displayName: 'kite',
      createdAtUnixMs: 1,
      lastOpenedAtUnixMs: 1,
      pinned: false,
      available: true,
    },
  ],
  agents: [],
};

describe('AppWorkbenchAdapter', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    resetThreadViewAssociationsForTests();
    resetDockScopeStoreForTest();
    vi.clearAllMocks();
  });

  it('stays unmounted by default when alwaysActive is false', () => {
    const onActiveChange = vi.fn();
    const { container } = render(
      <AppWorkbenchAdapter {...baseProps} storage={createMemoryStorage()} onActiveChange={onActiveChange} />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('unified-workbench-stage-layer')).toBeNull();
    expect(onActiveChange).toHaveBeenCalledWith(false);
  });

  it('mounts permanently with alwaysActive, switches threads without auto-piling, and supports manual + conversation fusion', async () => {
    const storage = createMemoryStorage();
    const onSelectThread = vi.fn();
    const onNewThread = vi.fn();
    const renderPrimaryChat = vi.fn(() => (
      <div data-testid="primary-chat-slot">primary</div>
    ));

    const { rerender } = render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={sampleThreads}
        selectedThreadId="t-1"
        onSelectThread={onSelectThread}
        onNewThread={onNewThread}
        renderPrimaryChat={renderPrimaryChat}
      />,
    );

    expect(screen.getByTestId('unified-workbench-stage-layer')).toBeTruthy();
    expect(screen.queryByTestId('workbench-adapter-bar')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
    expect(screen.getAllByTestId('primary-chat-slot')).toHaveLength(1);
    expect(screen.queryByTestId('mock-chat-view')).toBeNull();

    // Sidebar switches to unassociated t-2: switches to t-2's own clean view WITHOUT stacking t-1.
    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={[
          { ...sampleThreads[0], title: 'Renamed Plan' },
          sampleThreads[1],
        ]}
        selectedThreadId="t-2"
        onSelectThread={onSelectThread}
        onNewThread={onNewThread}
        renderPrimaryChat={renderPrimaryChat}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Fix Layout' })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: 'Renamed Plan' })).toBeNull();
    });
    expect(screen.getAllByTestId('primary-chat-slot')).toHaveLength(1);

    // Manually add t-1 into t-2's view via "+" -> Add Conversation: both now fuse into the same view!
    fireEvent.click(screen.getByTestId('workbench-create-menu-trigger'));
    fireEvent.click(screen.getByTestId('create-menu-item-thread:t-1'));
    expect(onSelectThread).toHaveBeenCalledWith('t-1');
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Renamed Plan' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Fix Layout' })).toBeTruthy();
    });

    // Clicking tab strip thread notifies Left Sidebar selection sync.
    fireEvent.click(screen.getByRole('tab', { name: 'Fix Layout' }));
    expect(onSelectThread).toHaveBeenLastCalledWith('t-2');

    // + -> Agent Thread triggers onNewThread inside the current view.
    fireEvent.click(screen.getByTestId('workbench-create-menu-trigger'));
    fireEvent.click(screen.getByText('Agent Thread'));
    expect(onNewThread).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('tab', { name: 'Threads' })).toBeTruthy();
  });

  it('keeps the primary ChatView instance mounted without remounting across ephemeral draft transitions', async () => {
    const storage = createMemoryStorage();
    let mountCount = 0;
    const PersistentPrimary: React.FC = () => {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <div data-testid="persistent-primary-chat">alive</div>;
    };

    const { rerender } = render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={sampleThreads}
        selectedThreadId={null}
        renderPrimaryChat={() => <PersistentPrimary />}
      />,
    );
    expect(mountCount).toBe(1);
    expect(screen.getByRole('tab', { name: 'Threads' })).toBeTruthy();

    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={sampleThreads}
        selectedThreadId="draft-abc123"
        renderPrimaryChat={() => <PersistentPrimary />}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'New thread' })).toBeTruthy();
    });
    expect(mountCount).toBe(1);
    expect(screen.getByTestId('persistent-primary-chat')).toBeTruthy();
  });

  it('activates WorkbenchHost on kite:workbench:open-file and renders VirtualizedCodeViewer', async () => {
    const onActiveChange = vi.fn();
    render(
      <AppWorkbenchAdapter {...baseProps} storage={createMemoryStorage()} onActiveChange={onActiveChange} />,
    );

    let prevented = false;
    act(() => {
      const ev = new CustomEvent(WORKBENCH_OPEN_FILE_COLON_EVENT, {
        detail: { path: 'src/App.tsx', line: 42 },
        cancelable: true,
      });
      prevented = !window.dispatchEvent(ev);
    });

    expect(prevented).toBe(true);
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId('unified-workbench-stage-layer')).toBeTruthy();
    expect(screen.queryByTestId('workbench-adapter-bar')).toBeNull();
    expect(screen.getByRole('tab', { name: 'App.tsx' })).toBeTruthy();
    const viewer = await screen.findByTestId('mock-code-viewer');
    expect(viewer.getAttribute('data-file-path')).toBe('src/App.tsx');
    expect(viewer.getAttribute('data-target-line')).toBe('42');
  });

  it('routes .md, .csv, and media files to rich center preview surfaces', async () => {
    render(<AppWorkbenchAdapter {...baseProps} alwaysActive storage={createMemoryStorage()} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_FILE_COLON_EVENT, {
          detail: { path: 'docs/README.md' },
          cancelable: true,
        }),
      );
    });
    const md = await screen.findByTestId('mock-markdown-surface');
    expect(md.getAttribute('data-source-path')).toBe('docs/README.md');
    expect(md.getAttribute('data-readonly')).toBe('true');
    const mdSurface = md.closest('[data-testid="workbench-editor-surface"]') as HTMLElement;
    expect(within(mdSurface).queryByText('docs/README.md')).toBeNull();

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_FILE_COLON_EVENT, {
          detail: { path: 'data/metrics.csv' },
          cancelable: true,
        }),
      );
    });
    const csv = await screen.findByTestId('mock-csv-viewer');
    expect(csv.getAttribute('data-file-path')).toBe('data/metrics.csv');
    const csvSurface = csv.closest('[data-testid="workbench-editor-surface"]') as HTMLElement;
    expect(within(csvSurface).getByText('data/metrics.csv')).toBeTruthy();

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_FILE_COLON_EVENT, {
          detail: { path: 'shot.png' },
          cancelable: true,
        }),
      );
    });
    const media = await screen.findByTestId('mock-media-preview');
    expect(media.getAttribute('data-kind')).toBe('image');
    expect(media.getAttribute('data-name')).toBe('shot.png');
  });

  it('normalizes file:/// URIs with #L anchors, reuses one tab across lines, and resolves media/markdown URIs cleanly', async () => {
    render(<AppWorkbenchAdapter {...baseProps} alwaysActive storage={createMemoryStorage()} />);

    const rawCode188 = 'file:///C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts#L188';
    const rawCode204 = 'file:///C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts#L204';
    const cleanCode = 'C:/Users/dev/projects/kite/src/components/views/chat/turnPolling.ts';

    act(() => {
      openFileInCenterWorkbench({ path: rawCode188, splitBesideThread: true });
    });

    expect(screen.getByRole('tab', { name: 'turnPolling.ts' })).toBeTruthy();
    const viewer = await screen.findByTestId('mock-code-viewer');
    expect(viewer.getAttribute('data-file-path')).toBe(cleanCode);
    expect(viewer.getAttribute('data-target-line')).toBe('188');
    expect(viewer.textContent).toContain(cleanCode);

    // Opening another line anchor on the same file reuses the tab and updates targetLine.
    act(() => {
      openFileInCenterWorkbench({ path: rawCode204, splitBesideThread: true });
    });
    expect(screen.getAllByRole('tab', { name: 'turnPolling.ts' })).toHaveLength(1);
    await waitFor(() => {
      expect(screen.getByTestId('mock-code-viewer').getAttribute('data-target-line')).toBe('204');
    });

    // Opening a media URI with percent-encoding, ?query, and #fragment renders MediaPreviewPane.
    act(() => {
      openFileInCenterWorkbench({ path: 'file:///C:/path%20with%20spaces/shot.png?v=1#preview', splitBesideThread: true });
    });
    const media = await screen.findByTestId('mock-media-preview');
    expect(media.getAttribute('data-kind')).toBe('image');
    expect(media.getAttribute('data-name')).toBe('shot.png');
    expect(media.getAttribute('data-path')).toBe('C:/path with spaces/shot.png');

    // Opening a markdown URI with a hash fragment renders ProMarkdownSurface with clean sourcePath.
    act(() => {
      openFileInCenterWorkbench({ path: 'file:///C:/docs/guide.md#intro', splitBesideThread: true });
    });
    const md = await screen.findByTestId('mock-markdown-surface');
    expect(md.getAttribute('data-source-path')).toBe('C:/docs/guide.md');
  });

  it('claims file opens on worktree spaceKey and renders external images via global + base64 fallback', async () => {
    const ipc = await import('../../lib/ipc');
    vi.mocked(ipc.readFilesMediaInfo).mockRejectedValueOnce(new Error('protocol unavailable'));

    render(
      <AppWorkbenchAdapter
        {...baseProps}
        spaceKey="ws-1::wt:feat/demo"
        worktreePath="/repos/kite-wt-demo"
        alwaysActive
        storage={createMemoryStorage()}
      />,
    );

    let claimed = false;
    act(() => {
      claimed = openFileInCenterWorkbench({
        path: 'C:/external/missing-in-ws.png',
        workspaceId: 'ws-1',
      });
    });
    expect(claimed).toBe(true);

    const media = await screen.findByTestId('mock-media-preview');
    expect(media.getAttribute('data-kind')).toBe('image');
    expect(media.getAttribute('data-name')).toBe('missing-in-ws.png');
    expect(media.getAttribute('data-src')).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('splits side-by-side beside the active thread and reuses the companion editor group for subsequent files', async () => {
    render(<AppWorkbenchAdapter {...baseProps} alwaysActive storage={createMemoryStorage()} />);

    expect(document.querySelectorAll('.workbench-group')).toHaveLength(1);

    act(() => {
      openFileInCenterWorkbench({ path: 'src/first.ts', splitBesideThread: true });
    });

    await waitFor(() => {
      expect(document.querySelectorAll('.workbench-group')).toHaveLength(2);
    });
    expect(screen.getByRole('tab', { name: 'Threads' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'first.ts' })).toBeTruthy();

    // Return focus to the thread group, then open a second file: it must reuse the companion group (still 2 groups).
    fireEvent.click(screen.getByRole('tab', { name: 'Threads' }));
    act(() => {
      openFileInCenterWorkbench({ path: 'src/second.ts', splitBesideThread: true });
    });

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'second.ts' })).toBeTruthy();
    });
    expect(document.querySelectorAll('.workbench-group')).toHaveLength(2);
  });

  it('opens subagent tabs in the horizontal companion split and reuses the companion group', async () => {
    render(<AppWorkbenchAdapter {...baseProps} alwaysActive storage={createMemoryStorage()} />);

    let claimed = false;
    act(() => {
      claimed = openSubagentInWorkbench({
        threadId: 't-1',
        subagentId: 'sub-1',
        childThreadId: 'child-1',
        role: 'Code Reviewer',
        workspaceId: 'ws-1',
      });
    });

    expect(claimed).toBe(true);
    await waitFor(() => {
      expect(document.querySelectorAll('.workbench-group')).toHaveLength(2);
    });
    expect(screen.getByRole('tab', { name: 'Code Reviewer' })).toBeTruthy();
    const surface = await screen.findByTestId('workbench-subagent-surface');
    expect(surface.getAttribute('data-subagent-id')).toBe('sub-1');

    // Opening a file afterwards reuses the same companion group (still 2 groups).
    fireEvent.click(screen.getByRole('tab', { name: 'Threads' }));
    act(() => {
      openFileInCenterWorkbench({ path: 'src/notes.ts', splitBesideThread: true });
    });
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'notes.ts' })).toBeTruthy();
    });
    expect(document.querySelectorAll('.workbench-group')).toHaveLength(2);
  });

  it('claims hyphenated events and supports diff, terminal, and kite:workbench:open-browser surfaces', async () => {
    render(<AppWorkbenchAdapter {...baseProps} alwaysActive storage={createMemoryStorage()} />);

    let fileClaimed = false;
    let diffClaimed = false;
    act(() => {
      fileClaimed = openFileInCenterWorkbench({ path: 'src/index.ts', line: 7 });
      diffClaimed = openDiffInCenterWorkbench({ path: 'src/App.tsx', staged: true });
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_DIFF_COLON_EVENT, {
          detail: { path: 'src/main.ts', staged: false },
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_TERMINAL_EVENT, {
          detail: { terminalId: 'term-alpha', title: 'Build Shell', shell: 'powershell', split: 'horizontal' },
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { url: 'http://localhost:3000', title: 'Local App', split: 'vertical' },
          cancelable: true,
        }),
      );
    });

    expect(fileClaimed).toBe(true);
    expect(diffClaimed).toBe(true);
    expect(screen.getByRole('tab', { name: 'index.ts' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Diff: App.tsx' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Local App' })).toBeTruthy();
    expect(screen.getAllByTestId('workbench-resizer-horizontal').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('tab', { name: 'Diff: App.tsx' }));
    const diffViews = await screen.findAllByTestId('mock-diffs-view');
    const appDiffView = diffViews.find((el) => el.getAttribute('data-initial-focus-path') === 'src/App.tsx');
    expect(appDiffView).toBeTruthy();
    expect(appDiffView?.getAttribute('data-surface-role')).toBe('workbench');
    expect(appDiffView?.getAttribute('data-initial-filter')).toBe('staged');

    const browser = await screen.findByTestId('mock-browser-view');
    expect(browser.getAttribute('data-workspace-id')).toBe('ws-1');
    expect(browser.getAttribute('data-occluded')).toBe('false');

    const terminal = await screen.findByTestId('mock-terminal-view');
    expect(terminal.getAttribute('data-pane-id')).toBe('tab-terminal-term-alpha');
    expect(terminal.getAttribute('data-workspace-id')).toBe('ws-1');
    expect(terminal.getAttribute('data-initial-engine')).toBe('powershell');
    expect(terminal.getAttribute('data-chrome')).toBe('pane');
    expect(terminal.getAttribute('data-compact')).toBe('true');
    expect(terminal.getAttribute('data-focused')).toBe('true');
  });

  it('renders side-panel-toggle only when rightDockVisible is false', () => {
    const onToggleRightDock = vi.fn();
    const storage = createMemoryStorage();
    const { rerender } = render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        rightDockVisible={false}
        dockPosition="right"
        onToggleRightDock={onToggleRightDock}
      />,
    );

    const toggle = screen.getByTestId('side-panel-toggle');
    expect(toggle.getAttribute('data-dock-position')).toBe('right');
    fireEvent.click(toggle);
    expect(onToggleRightDock).toHaveBeenCalledTimes(1);

    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        rightDockVisible
        dockPosition="right"
        onToggleRightDock={onToggleRightDock}
      />,
    );
    expect(screen.queryByTestId('side-panel-toggle')).toBeNull();
  });

  it('closes back to unmounted when closing last tab in non-alwaysActive mode and ignores foreign workspaces', async () => {
    const onActiveChange = vi.fn();
    render(
      <AppWorkbenchAdapter {...baseProps} storage={createMemoryStorage()} onActiveChange={onActiveChange} />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_FILE_COLON_EVENT, {
          detail: { path: 'src/other.ts', workspaceId: 'ws-other' },
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { url: 'http://example.com', workspaceId: 'ws-other' },
          cancelable: true,
        }),
      );
    });
    expect(screen.queryByTestId('unified-workbench-stage-layer')).toBeNull();

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_FILE_COLON_EVENT, {
          detail: { path: 'src/only.ts' },
          cancelable: true,
        }),
      );
    });
    expect(screen.getByTestId('unified-workbench-stage-layer')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close only.ts' }));

    await waitFor(() => {
      expect(screen.queryByTestId('unified-workbench-stage-layer')).toBeNull();
    });
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
  });

  it('never renders FloatingTerminalDrawer and hides cleanly when obscured without unmounting terminal', async () => {
    const storage = createMemoryStorage();
    const { rerender } = render(
      <AppWorkbenchAdapter {...baseProps} storage={storage} isObscured={false} />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_TERMINAL_EVENT, {
          detail: { terminalId: 't-keep', title: 'Keep Alive' },
          cancelable: true,
        }),
      );
    });

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(screen.queryByRole('region', { name: 'Floating terminal drawer' })).toBeNull();

    const term = await screen.findByTestId('mock-terminal-view');
    expect(term.getAttribute('data-focused')).toBe('true');

    rerender(<AppWorkbenchAdapter {...baseProps} storage={storage} isObscured />);
    const layer = screen.getByTestId('unified-workbench-stage-layer');
    expect(layer.getAttribute('aria-hidden')).toBe('true');
    expect(layer.classList.contains('mode-layer--visible')).toBe(false);
    expect(screen.getByTestId('mock-terminal-view').getAttribute('data-focused')).toBe('false');
  });

  it('delegates thread tabs without double-claiming ownsNewThreadRequests in non-alwaysActive mode', async () => {
    const storage = createMemoryStorage();
    render(<AppWorkbenchAdapter {...baseProps} storage={storage} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_FILE_COLON_EVENT, {
          detail: { path: 'src/a.ts' },
          cancelable: true,
        }),
      );
    });

    fireEvent.click(screen.getByTestId('workbench-create-menu-trigger'));
    fireEvent.click(screen.getByText('Agent Thread'));

    const chat = await screen.findByTestId('mock-chat-view');
    expect(chat.getAttribute('data-embedded')).toBe('true');
    expect(chat.getAttribute('data-owns-new')).toBe('false');
  });

  it('isolates splits, browser scope, and RightDock per thread and symmetrically migrates them when closing anchor in a fused view', async () => {
    const storage = createMemoryStorage();
    const threeThreads: ChatThreadSummary[] = [
      ...sampleThreads,
      { id: 't-3', title: 'Third Thread', workspaceId: 'ws-1', provider: 'antigravity', status: 'idle' },
    ];
    const onSelectThread = vi.fn();

    // Seed RightDock state on t-1 (visible with Diffs tab)
    setDockScopeVisible('thread:t-1', true);
    ensureDockScopeTab('thread:t-1', { id: 'diffs', kind: 'diffs' }, { activate: true });

    const { rerender } = render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={threeThreads}
        selectedThreadId="t-1"
        onSelectThread={onSelectThread}
      />,
    );

    // Open a file split and browser inside t-1
    act(() => {
      openFileInCenterWorkbench({ path: 'src/thread-one.ts', splitBesideThread: true });
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { url: 'http://localhost:5173', title: 'Dev App' },
          cancelable: true,
        }),
      );
    });
    expect(screen.getByRole('tab', { name: 'thread-one.ts' })).toBeTruthy();
    const browserInT1 = await screen.findByTestId('mock-browser-view');
    expect(browserInT1.getAttribute('data-scope-key')).toBe('thread:t-1');

    // Switch to unassociated t-3: t-1's tabs and splits do NOT bleed into t-3
    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={threeThreads}
        selectedThreadId="t-3"
        onSelectThread={onSelectThread}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Third Thread' })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: 'thread-one.ts' })).toBeNull();
      expect(screen.queryByRole('tab', { name: 'Initial Plan' })).toBeNull();
    });

    // Return to t-1: restores t-1's splits cleanly
    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={threeThreads}
        selectedThreadId="t-1"
        onSelectThread={onSelectThread}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'thread-one.ts' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
    });

    // Manually fuse t-2 into t-1's view via "+" -> Add Conversation in the primary pane
    fireEvent.click(screen.getAllByTestId('workbench-create-menu-trigger')[0]);
    fireEvent.click(screen.getByTestId('create-menu-item-thread:t-2'));
    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={threeThreads}
        selectedThreadId="t-2"
        onSelectThread={onSelectThread}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Fix Layout' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'thread-one.ts' })).toBeTruthy();
    });

    // Switch away to t-3 and come back via t-2 (non-anchor): restores the fused view and focuses t-2!
    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={threeThreads}
        selectedThreadId="t-3"
        onSelectThread={onSelectThread}
      />,
    );
    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: 'thread-one.ts' })).toBeNull();
    });

    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={threeThreads}
        selectedThreadId="t-2"
        onSelectThread={onSelectThread}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Fix Layout' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'thread-one.ts' })).toBeTruthy();
    });

    // Close the original anchor tab (t-1) while t-2 stays open:
    // t-2 inherits the splits + RightDock state cleanly, and t-1 separates into its own clean view!
    fireEvent.click(screen.getByTestId('tab-close-tab-thread-t-1'));
    expect(onSelectThread).toHaveBeenLastCalledWith('t-2');
    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: 'Initial Plan' })).toBeNull();
      expect(screen.getByRole('tab', { name: 'Fix Layout' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'thread-one.ts' })).toBeTruthy();
    });
    expect(getDockScopeState('thread:t-2').visible).toBe(true);
    expect(getDockScopeState('thread:t-2').tabs.some((t) => t.id === 'diffs')).toBe(true);
    expect(getDockScopeState('thread:t-1').visible).toBe(false);

    // Selecting separated t-1 from Left Sidebar now opens a fresh solo view without thread-one.ts
    rerender(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={storage}
        threads={threeThreads}
        selectedThreadId="t-1"
        onSelectThread={onSelectThread}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: 'thread-one.ts' })).toBeNull();
      expect(screen.queryByRole('tab', { name: 'Fix Layout' })).toBeNull();
    });
  });

  it('does not ping-pong loop when closing an active non-anchor real thread tab with real React state', async () => {
    const storage = createMemoryStorage();
    const selectCalls: string[] = [];

    const StatefulHarness: React.FC = () => {
      const [selectedThreadId, setSelectedThreadId] = React.useState<string | null>('t-1');
      return (
        <div>
          <div data-testid="active-selected-thread">{selectedThreadId ?? ''}</div>
          <AppWorkbenchAdapter
            {...baseProps}
            alwaysActive
            storage={storage}
            threads={sampleThreads}
            selectedThreadId={selectedThreadId}
            onSelectThread={(tid) => {
              selectCalls.push(tid);
              if (selectCalls.length <= 12) {
                setSelectedThreadId(tid);
              }
            }}
          />
        </div>
      );
    };

    render(<StatefulHarness />);
    expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();

    // Fuse t-2 into t-1's view (t-1 is anchor, t-2 becomes selectedThreadId).
    fireEvent.click(screen.getByTestId('workbench-create-menu-trigger'));
    fireEvent.click(screen.getByTestId('create-menu-item-thread:t-2'));
    await waitFor(() => {
      expect(screen.getByTestId('active-selected-thread').textContent).toBe('t-2');
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Fix Layout' })).toBeTruthy();
    });

    selectCalls.length = 0;

    // Close the active non-anchor thread tab (t-2). Must settle cleanly on t-1 with zero A<->B loop.
    fireEvent.click(screen.getByTestId('tab-close-tab-thread-t-2'));

    await waitFor(() => {
      expect(screen.getByTestId('active-selected-thread').textContent).toBe('t-1');
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: 'Fix Layout' })).toBeNull();
    });

    // Give React several macrotask ticks to expose any asynchronous ping-pong oscillation.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });

    expect(screen.getByTestId('active-selected-thread').textContent).toBe('t-1');
    expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Fix Layout' })).toBeNull();
    expect(selectCalls.length).toBeLessThanOrEqual(2);
    expect(selectCalls.every((id) => id === 't-1')).toBe(true);
  });

  it('does not ping-pong loop or resurrect closed ephemeral draft when closing a new thread opened beside another', async () => {
    const storage = createMemoryStorage();
    const selectCalls: string[] = [];

    const StatefulDraftHarness: React.FC = () => {
      const [selectedThreadId, setSelectedThreadId] = React.useState<string | null>('t-1');
      return (
        <div>
          <div data-testid="active-selected-thread">{selectedThreadId ?? ''}</div>
          <AppWorkbenchAdapter
            {...baseProps}
            alwaysActive
            storage={storage}
            threads={sampleThreads}
            selectedThreadId={selectedThreadId}
            onSelectThread={(tid) => {
              selectCalls.push(tid);
              if (selectCalls.length <= 12) {
                setSelectedThreadId(tid);
              }
            }}
            onNewThread={() => {
              selectCalls.push('draft-new-1');
              if (selectCalls.length <= 12) {
                setSelectedThreadId('draft-new-1');
              }
            }}
          />
        </div>
      );
    };

    render(<StatefulDraftHarness />);
    expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();

    // Open a new ephemeral thread beside t-1 via "+" -> Agent Thread.
    fireEvent.click(screen.getByTestId('workbench-create-menu-trigger'));
    fireEvent.click(screen.getByText('Agent Thread'));
    await waitFor(() => {
      expect(screen.getByTestId('active-selected-thread').textContent).toBe('draft-new-1');
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'New thread' })).toBeTruthy();
    });

    selectCalls.length = 0;

    // Close the newly opened ephemeral draft tab. Must settle on t-1 without looping or recreating draft-new-1.
    fireEvent.click(screen.getByTestId('tab-close-tab-thread-draft-new-1'));

    await waitFor(() => {
      expect(screen.getByTestId('active-selected-thread').textContent).toBe('t-1');
      expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: 'New thread' })).toBeNull();
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 220));
    });

    expect(screen.getByTestId('active-selected-thread').textContent).toBe('t-1');
    expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'New thread' })).toBeNull();
    expect(selectCalls.length).toBeLessThanOrEqual(2);
    expect(selectCalls.every((id) => id === 't-1')).toBe(true);
    expect(storage.getItem('kite.workbench.layout.v1:thread:draft-new-1')).toBeNull();
  });

  it('ignores kite:workbench:open-browser when placement is right-dock so the thread stays visible side-by-side', () => {
    const onActiveChange = vi.fn();
    render(
      <AppWorkbenchAdapter
        {...baseProps}
        storage={createMemoryStorage()}
        onActiveChange={onActiveChange}
      />,
    );

    let prevented = false;
    act(() => {
      const ev = new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
        detail: {
          url: 'http://localhost:5173',
          placement: 'right-dock',
          focusOnNavigation: false,
        },
        cancelable: true,
      });
      prevented = !window.dispatchEvent(ev);
    });

    expect(prevented).toBe(false);
    expect(screen.queryByTestId('unified-workbench-stage-layer')).toBeNull();
    expect(onActiveChange).not.toHaveBeenCalledWith(true);
  });

  it('forwards requestedUrl and navigationNonce to BrowserView, splits beside the thread, and reuses one browser tab across URLs', async () => {
    render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={createMemoryStorage()}
        threads={sampleThreads}
        selectedThreadId="t-1"
      />,
    );

    const urlA = 'http://127.0.0.1:45678/__kite_preview/tokA/index.html';
    const urlB = 'http://127.0.0.1:45679/__kite_preview/tokB/variant-b.html';

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { url: urlA, workspaceId: 'ws-1' },
          cancelable: true,
        }),
      );
    });

    // Keeps the active thread visible side-by-side and shows clean preview filename as tab title
    expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'index.html' })).toBeTruthy();
    expect(screen.getAllByTestId('workbench-resizer-horizontal').length).toBeGreaterThanOrEqual(1);

    const browserFirst = await screen.findByTestId('mock-browser-view');
    expect(browserFirst.getAttribute('data-requested-url')).toBe(urlA);
    const firstNonce = Number(browserFirst.getAttribute('data-nav-nonce'));
    expect(firstNonce).toBeGreaterThan(0);

    // Opening a second URL reuses the single Workbench browser tab without spawning competing BrowserViews
    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { url: urlB, workspaceId: 'ws-1' },
          cancelable: true,
        }),
      );
    });

    expect(screen.getAllByTestId('mock-browser-view')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'variant-b.html' })).toBeTruthy();
    const browserSecond = screen.getByTestId('mock-browser-view');
    expect(browserSecond.getAttribute('data-requested-url')).toBe(urlB);
    expect(Number(browserSecond.getAttribute('data-nav-nonce'))).toBeGreaterThan(firstNonce);
  });

  it('splits beside the thread without re-navigating when agent reveal supplies a surfaceId', async () => {
    render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={createMemoryStorage()}
        threads={sampleThreads}
        selectedThreadId="t-1"
      />,
    );

    let claimed = false;
    act(() => {
      const ev = new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
        detail: {
          surfaceId: 'surf-agent-42',
          url: 'http://127.0.0.1:3000/login',
          title: 'Login — App',
          workspaceId: 'ws-1',
        },
        cancelable: true,
      });
      claimed = !window.dispatchEvent(ev);
    });

    expect(claimed).toBe(true);
    expect(screen.getByRole('tab', { name: 'Initial Plan' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Login — App' })).toBeTruthy();
    expect(screen.getAllByTestId('workbench-resizer-horizontal').length).toBeGreaterThanOrEqual(1);

    const browser = await screen.findByTestId('mock-browser-view');
    expect(browser.getAttribute('data-requested-url')).toBe('');
    expect(browser.getAttribute('data-nav-nonce')).toBe('');
  });

  it('never splits a second BrowserView when split or blank browser open fires while a browser tab already exists, and reports query state', async () => {
    const { hasOpenWorkbenchBrowserTab } = await import('../../lib/terminalLinkNav');
    render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={createMemoryStorage()}
        threads={sampleThreads}
        selectedThreadId="t-1"
      />,
    );

    // 1. Before any browser tab exists, query reports false.
    expect(hasOpenWorkbenchBrowserTab()).toBe(false);
    expect(screen.queryAllByTestId('mock-browser-view')).toHaveLength(0);

    // 2. Opening the first browser tab creates exactly one BrowserView beside the thread.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { surfaceId: 'surf-1', url: 'http://127.0.0.1:3000', title: 'App 1', workspaceId: 'ws-1' },
          cancelable: true,
        }),
      );
    });
    expect(await screen.findAllByTestId('mock-browser-view')).toHaveLength(1);
    expect(hasOpenWorkbenchBrowserTab()).toBe(true);

    // 3. Explicit split='horizontal' and blank opens reuse the single BrowserView instead of creating left+right browsers.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { surfaceId: 'surf-2', url: 'http://127.0.0.1:3000/next', title: 'App 2', workspaceId: 'ws-1', split: 'horizontal' },
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { workspaceId: 'ws-1' },
          cancelable: true,
        }),
      );
    });
    expect(screen.getAllByTestId('mock-browser-view')).toHaveLength(1);
    expect(screen.getAllByTestId('workbench-resizer-horizontal')).toHaveLength(1);
  });

  it('routes Swarm inspection to RightDock instead of opening a Center Workbench tab', () => {
    const rightDockEvents: Array<{ threadId?: string; mode?: string }> = [];
    const onRightDock = (ev: Event) => {
      rightDockEvents.push((ev as CustomEvent<{ threadId?: string; mode?: string }>).detail);
    };
    window.addEventListener('kite:open-right-dock-subagent', onRightDock);
    try {
      render(
        <AppWorkbenchAdapter
          {...baseProps}
          alwaysActive
          storage={createMemoryStorage()}
          threads={sampleThreads}
          selectedThreadId="t-1"
        />,
      );

      let claimed = true;
      act(() => {
        claimed = openSubagentInWorkbench({
          threadId: 't-1',
          swarmId: 'sw-42',
          mode: 'swarm',
          workspaceId: 'ws-1',
        });
      });

      expect(claimed).toBe(false);
      expect(rightDockEvents).toContainEqual(
        expect.objectContaining({ threadId: 't-1', mode: 'swarm' }),
      );
      expect(document.querySelectorAll('.workbench-group')).toHaveLength(1);
    } finally {
      window.removeEventListener('kite:open-right-dock-subagent', onRightDock);
    }
  });

  it('makes the workbench editor header path click-to-copy and right-click revealable', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const ipc = await import('../../lib/ipc');
    vi.mocked(ipc.revealFile).mockClear();

    render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={createMemoryStorage()}
        threads={sampleThreads}
        selectedThreadId="t-1"
      />,
    );

    const extPath = 'C:/Users/PC/Desktop/Proyectos/kite-mobile/dist/KiteRemote-v0.7.7-b36.apk';
    act(() => {
      openFileInCenterWorkbench({ path: extPath, workspaceId: 'ws-1' });
    });

    const pathBtn = await screen.findByRole('button', { name: `Copy path ${extPath}` });
    fireEvent.click(pathBtn);
    expect(writeText).toHaveBeenCalledWith(extPath);
    const copiedBtn = screen.getByRole('button', { name: `Copied ${extPath}` });
    expect(copiedBtn).toHaveAttribute('data-copied', 'true');
    expect(copiedBtn).toHaveTextContent('Copied');

    fireEvent.contextMenu(copiedBtn);
    expect(screen.getByRole('menuitem', { name: 'Copy path' })).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('menuitem', { name: /Reveal in File Explorer|Reveal in Finder|Open in File Manager/i }),
    );
    expect(ipc.revealFile).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      path: extPath,
    });
  });

  it('closes native browser surfaces immediately when closing the Center Workbench browser tab', async () => {
    closeBrowserScopeSurfacesMock.mockClear();
    render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={createMemoryStorage()}
        threads={sampleThreads}
        selectedThreadId="t-1"
      />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'YouTube', workspaceId: 'ws-1' },
          cancelable: true,
        }),
      );
    });
    expect(await screen.findByTestId('mock-browser-view')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: /Close YouTube/i });
    fireEvent.click(closeBtn);

    expect(screen.queryByTestId('mock-browser-view')).toBeNull();
    expect(closeBrowserScopeSurfacesMock).toHaveBeenCalledWith('ws-1', 'thread:t-1', {
      preserveActiveAgents: true,
    });
  });

  it('keeps browser surfaces alive when closing Center Workbench browser tab if RightDock still hosts browser in the same scope', async () => {
    closeBrowserScopeSurfacesMock.mockClear();
    ensureDockScopeTab('thread:t-1', { id: 'browser', kind: 'browser', ephemeral: true }, { activate: true });
    render(
      <AppWorkbenchAdapter
        {...baseProps}
        alwaysActive
        storage={createMemoryStorage()}
        threads={sampleThreads}
        selectedThreadId="t-1"
      />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKBENCH_OPEN_BROWSER_EVENT, {
          detail: { url: 'https://www.youtube.com/', title: 'YouTube', workspaceId: 'ws-1' },
          cancelable: true,
        }),
      );
    });
    expect(await screen.findByTestId('mock-browser-view')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Close YouTube/i }));
    expect(screen.queryByTestId('mock-browser-view')).toBeNull();
    expect(closeBrowserScopeSurfacesMock).not.toHaveBeenCalled();
  });
});
