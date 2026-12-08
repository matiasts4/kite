import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentBoardStage } from './AgentBoardStage';
import { ReviewStudioStage } from './ReviewStudioStage';
import { SidebarFilesExplorerBand } from '../../sidebar/SidebarFilesExplorerBand';
import { batchPublishModHostSlices, resetModHostStoreForTests } from '../../../lib/mods/modHostContext';
import { MOD_INTENT_EVENT, type ModIntentEventDetail } from '../../../lib/mods/modIntentDispatcher';
import type { ModParameterizedIntent } from '../../../lib/mods/modTypes';
import { OPEN_RIGHT_DOCK_FILE_EVENT } from '../../../lib/filePreviewNav';
import { resetLayoutPreferencesForTests, setLayoutOption } from '../../../lib/templates/templateRuntime';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type { AgentProfile, FilesEntry, Workspace } from '../../../types';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { WorkspaceChanges } from '../../../lib/ipc/git';

const ipcCoreMocks = vi.hoisted(() => ({
  isTauriEnvironment: vi.fn(() => true),
}));

const gitIpcMocks = vi.hoisted(() => ({
  readWorkspaceChanges: vi.fn(),
  readWorkspaceFileDiff: vi.fn(),
  stageWorkspaceChanges: vi.fn(),
  unstageWorkspaceChanges: vi.fn(),
}));

const filesIpcMocks = vi.hoisted(() => ({
  ensureFilesResource: vi.fn(),
  listFilesDirectory: vi.fn(),
}));

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return { ...actual, ...ipcCoreMocks };
});

vi.mock('../../../lib/ipc/git', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/git')>('../../../lib/ipc/git');
  return { ...actual, ...gitIpcMocks };
});

vi.mock('../../../lib/ipc/files', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/files')>('../../../lib/ipc/files');
  return { ...actual, ...filesIpcMocks };
});

const WORKSPACES: Workspace[] = [
  { id: 'ws-kite', displayName: 'kite', createdAtUnixMs: 1_700_000_000_000, lastOpenedAtUnixMs: 1_700_000_000_000, pinned: false, available: true },
  { id: 'ws-docs', displayName: 'docs', createdAtUnixMs: 1_699_999_000_000, lastOpenedAtUnixMs: 1_699_999_000_000, pinned: false, available: true },
];

const AGENTS: AgentProfile[] = [
  {
    id: 'agent-1',
    name: 'Neon Designer',
    engine: 'antigravity',
    avatar: null,
    createdAtUnixMs: 1_700_000_000_000,
    pinned: false,
    order: 0,
    defaultModel: 'gemini-4',
  },
];

const THREADS: ChatThreadSummary[] = [
  {
    id: 'th-needs',
    title: 'Aprobar migración de esquema',
    workspaceId: 'ws-kite',
    status: 'waiting',
    updatedAtUnixMs: Date.now() - 120_000,
    pendingApproval: { requestId: 'ask-1', toolName: 'cargo_test', kind: 'approval' },
  },
  {
    id: 'th-working',
    title: 'Construir pipeline de previews',
    workspaceId: 'ws-kite',
    status: 'running',
    updatedAtUnixMs: Date.now() - 30_000,
    subagentRole: 'Builder',
  },
  {
    id: 'th-review',
    title: 'Auditar diff de Marketplace',
    workspaceId: 'ws-kite',
    status: 'idle',
    updatedAtUnixMs: Date.now() - 240_000,
  },
  {
    id: 'th-settled',
    title: 'Limpiar docs de release',
    workspaceId: 'ws-docs',
    status: 'idle',
    updatedAtUnixMs: Date.now() - 600_000,
  },
];

describe('AgentBoardStage, ReviewStudioStage & SidebarFilesExplorerBand', () => {
  let capturedIntents: ModParameterizedIntent[];
  let intentListener: (event: Event) => void;

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('es');
    resetLayoutPreferencesForTests();
    resetModHostStoreForTests();
    ipcCoreMocks.isTauriEnvironment.mockReturnValue(true);

    capturedIntents = [];
    intentListener = (event: Event) => {
      const detail = (event as CustomEvent<ModIntentEventDetail>).detail;
      if (detail?.intent) capturedIntents.push(detail.intent);
    };
    window.addEventListener(MOD_INTENT_EVENT, intentListener);
  });

  afterEach(() => {
    resetAppLocaleForTests();
    window.removeEventListener(MOD_INTENT_EVENT, intentListener);
    vi.clearAllMocks();
  });

  describe('AgentBoardStage', () => {
    it('classifies threads across 4 triage lanes, filters by workspace/search, opens inspector, resolves approval, and closes', async () => {
      const user = userEvent.setup();
      const onSelectThread = vi.fn();
      const onCloseStage = vi.fn();

      act(() => {
        batchPublishModHostSlices({
          threads: [
            { id: 'th-needs', title: 'Aprobar migración de esquema', status: 'needs-you', needsYou: true },
            { id: 'th-working', title: 'Construir pipeline de previews', status: 'running', isActive: true, contextPct: 54 },
            { id: 'th-review', title: 'Auditar diff de Marketplace', status: 'idle', isActive: true },
          ],
          asks: [
            {
              id: 'ask-1',
              threadId: 'th-needs',
              kind: 'approval',
              title: 'Ejecutar cargo test',
              summary: 'Solicita correr suite de Rust.',
              createdAtMs: 1_700_000_000_000,
            },
          ],
          git: {
            workspaceId: 'ws-kite',
            workspaceName: 'kite',
            branch: 'feat/v4',
            ahead: 1,
            behind: 0,
            changedCount: 3,
            modifiedFiles: [],
            worktrees: [],
          },
        });
      });

      render(
        <AgentBoardStage
          agents={AGENTS}
          onCloseStage={onCloseStage}
          onSelectThread={onSelectThread}
          selectedWorkspaceId="ws-kite"
          threads={THREADS}
          workspaces={WORKSPACES}
        />
      );

      const stage = screen.getByTestId('agent-board-stage');
      expect(stage).toHaveAttribute('data-columns', '4');

      expect(within(screen.getByTestId('agent-board-lane-needs-you')).getByTestId('agent-board-card-th-needs')).toBeInTheDocument();
      expect(within(screen.getByTestId('agent-board-lane-working')).getByTestId('agent-board-card-th-working')).toBeInTheDocument();
      expect(within(screen.getByTestId('agent-board-lane-review')).getByTestId('agent-board-card-th-review')).toBeInTheDocument();
      expect(within(screen.getByTestId('agent-board-lane-settled')).getByTestId('agent-board-card-th-settled')).toBeInTheDocument();

      // Workspace filter isolates ws-docs
      await user.click(screen.getByRole('button', { name: 'docs' }));
      expect(screen.queryByTestId('agent-board-card-th-needs')).not.toBeInTheDocument();
      expect(screen.getByTestId('agent-board-card-th-settled')).toBeInTheDocument();

      // Reset to all workspaces and filter by search query
      await user.click(screen.getByRole('button', { name: /Todos \(4\)/i }));
      await user.type(screen.getByLabelText('Filtrar tarjetas del tablero'), 'migración');
      expect(screen.getByTestId('agent-board-card-th-needs')).toBeInTheDocument();
      expect(screen.queryByTestId('agent-board-card-th-working')).not.toBeInTheDocument();

      // Open inline slide-over inspector and approve pending ask
      const card = screen.getByTestId('agent-board-card-th-needs');
      await user.click(within(card).getByRole('button', { name: /Aprobar migración de esquema/i }));

      const inspector = screen.getByTestId('agent-board-inspector');
      expect(within(inspector).getByText('Ejecutar cargo test')).toBeInTheDocument();

      await user.click(within(inspector).getByRole('button', { name: /Aprobar/i }));
      expect(capturedIntents).toContainEqual({
        type: 'approval.resolve',
        approvalId: 'ask-1',
        decision: 'approve',
        threadId: 'th-needs',
      });

      // Open thread from inspector -> invokes onSelectThread + onCloseStage
      await user.click(within(inspector).getByRole('button', { name: /Abrir hilo completo/i }));
      expect(onSelectThread).toHaveBeenCalledWith('th-needs');
      expect(onCloseStage).toHaveBeenCalledTimes(1);

      // Direct close button invokes onCloseStage
      await user.click(screen.getByTestId('agent-board-close'));
      expect(onCloseStage).toHaveBeenCalledTimes(2);
    });

    it('supports 3-column mode via useLayoutOptions(agent-kanban)', () => {
      act(() => {
        setLayoutOption('agent-kanban', 'columns', '3-col');
      });

      render(
        <AgentBoardStage
          agents={AGENTS}
          onCloseStage={vi.fn()}
          selectedWorkspaceId="ws-kite"
          threads={THREADS}
          workspaces={WORKSPACES}
        />
      );

      expect(screen.getByTestId('agent-board-stage')).toHaveAttribute('data-columns', '3');
      expect(screen.queryByTestId('agent-board-lane-settled')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('agent-board-lane-review')).getByTestId('agent-board-card-th-settled')).toBeInTheDocument();
    });

    it('switches live between en and es locales in AgentBoardStage', () => {
      act(() => {
        resetAppLocaleForTests('en');
      });

      render(
        <AgentBoardStage
          agents={AGENTS}
          onCloseStage={vi.fn()}
          selectedWorkspaceId="ws-kite"
          threads={THREADS}
          workspaces={WORKSPACES}
        />
      );

      expect(screen.getByRole('heading', { name: 'Agent Board' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Needs Attention' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Back to Threads/i })).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByRole('heading', { name: 'Tablero de Agentes' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Requiere tu atención' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Volver a Hilos/i })).toBeInTheDocument();
    });
  });

  describe('ReviewStudioStage', () => {
    it('renders changed files, updates N/M revisados progress, toggles Split/Unified diff, and dispatches Pedir revisión', async () => {
      const user = userEvent.setup();
      const onCloseStage = vi.fn();
      const composerEvents: Array<{ text: string }> = [];
      const onComposerInsert = (e: Event) => {
        composerEvents.push((e as CustomEvent<{ text: string }>).detail);
      };
      window.addEventListener('kite:insert-composer-text', onComposerInsert);

      const sampleChanges: WorkspaceChanges = {
        isRepo: true,
        branch: 'feat/agents-platform-v4',
        workspacePrefix: '',
        upstream: { ahead: 1, behind: 0 },
        files: [
          { path: 'src/App.tsx', status: 'modified', oldPath: null, staged: false, unstaged: true },
          { path: 'src/styles.css', status: 'added', oldPath: null, staged: true, unstaged: false },
        ],
      };
      gitIpcMocks.readWorkspaceChanges.mockResolvedValue(sampleChanges);
      gitIpcMocks.readWorkspaceFileDiff.mockResolvedValue({
        lines: [
          { kind: 'hunk', text: '@@ -1,2 +1,2 @@', oldNumber: null, newNumber: null },
          { kind: 'removed', text: '-oldLine()', oldNumber: 1, newNumber: null },
          { kind: 'added', text: '+newLine()', oldNumber: null, newNumber: 1 },
        ],
      });

      try {
        render(
          <ReviewStudioStage
            onCloseStage={onCloseStage}
            workspaceId="ws-kite"
            workspaceName="kite"
          />
        );

        await waitFor(() => {
          expect(screen.getByTestId('review-studio-progress')).toHaveTextContent('0/2 revisados');
        });
        expect(screen.getByText('feat/agents-platform-v4')).toBeInTheDocument();

        // Split mode is default -> .rs-diff-split rendered
        await waitFor(() => {
          expect(document.querySelector('.rs-diff-split')).not.toBeNull();
        });

        // Toggle per-file review checkbox -> 1/2 revisados
        await user.click(screen.getByRole('button', { name: 'Marcar src/App.tsx como revisado' }));
        expect(screen.getByTestId('review-studio-progress')).toHaveTextContent('1/2 revisados');

        // Toggle Unified diff mode -> .rs-diff-unified rendered
        await user.click(screen.getByRole('button', { name: 'Unificada' }));
        expect(document.querySelector('.rs-diff-unified')).not.toBeNull();
        expect(document.querySelector('.rs-diff-split')).toBeNull();

        // Click "Pedir revisión" -> dispatches kite:insert-composer-text
        await user.click(screen.getByTestId('review-studio-ask-agent'));
        expect(composerEvents).toHaveLength(1);
        expect(composerEvents[0].text).toContain('src/App.tsx');

        // Close button
        await user.click(screen.getByTestId('review-studio-close'));
        expect(onCloseStage).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener('kite:insert-composer-text', onComposerInsert);
      }
    });

    it('switches live between en and es locales in ReviewStudioStage', async () => {
      act(() => {
        resetAppLocaleForTests('en');
      });
      gitIpcMocks.readWorkspaceChanges.mockResolvedValue({
        isRepo: true,
        branch: 'feat/v4',
        workspacePrefix: '',
        upstream: { ahead: 0, behind: 0 },
        files: [],
      });

      render(<ReviewStudioStage onCloseStage={vi.fn()} workspaceId="ws-kite" workspaceName="kite" />);

      expect(screen.getByRole('heading', { name: 'Review Studio' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Split' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Unified' })).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByRole('heading', { name: 'Estudio de revisión' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Dividida' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Unificada' })).toBeInTheDocument();
    });
  });

  describe('SidebarFilesExplorerBand', () => {
    it('renders files & git changes, expands directories, emits file open callback, and invokes onSwitchToThreads', async () => {
      const user = userEvent.setup();
      const onOpenFile = vi.fn();
      const onSwitchToThreads = vi.fn();

      const rootEntries: FilesEntry[] = [
        { entryId: 'dir-src', displayName: 'src', kind: 'directory' } as FilesEntry,
        { entryId: 'file-readme', displayName: 'README.md', kind: 'file' } as FilesEntry,
      ];
      const srcEntries: FilesEntry[] = [
        { entryId: 'file-main', displayName: 'main.tsx', kind: 'file' } as FilesEntry,
      ];

      filesIpcMocks.ensureFilesResource.mockResolvedValue({
        resourceId: 'res-1',
        root: { entryId: 'root-1', displayName: 'kite', kind: 'directory' },
      });
      filesIpcMocks.listFilesDirectory.mockImplementation(
        async (_wsId: string, _resId: string, parentId: string) => ({
          entries: parentId === 'dir-src' ? srcEntries : rootEntries,
        })
      );
      gitIpcMocks.readWorkspaceChanges.mockResolvedValue({
        branch: 'feat/v4',
        files: [{ path: 'src/main.tsx', status: 'modified', oldPath: null, staged: false, unstaged: true }],
      });

      const rightDockFileEvents: string[] = [];
      const onRightDockFile = (e: Event) => {
        rightDockFileEvents.push((e as CustomEvent<{ relativePath: string }>).detail.relativePath);
      };
      window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onRightDockFile);

      try {
        render(
          <SidebarFilesExplorerBand
            onOpenFile={onOpenFile}
            onSwitchToThreads={onSwitchToThreads}
            workspaceId="ws-kite"
            workspaceName="kite"
          />
        );

        const tree = await screen.findByTestId('sidebar-files-tree');
        await waitFor(() => {
          expect(within(tree).getByText('src')).toBeInTheDocument();
          expect(within(tree).getByText('README.md')).toBeInTheDocument();
        });
        expect(screen.getByText('Cambios (1)')).toBeInTheDocument();
        expect(screen.getByText('feat/v4')).toBeInTheDocument();

        // Expand folder src -> loads and reveals main.tsx
        await user.click(within(tree).getByRole('button', { name: 'src' }));
        await waitFor(() => {
          expect(within(tree).getByText('main.tsx')).toBeInTheDocument();
        });

        // Clicking a file calls onOpenFile with relative path
        await user.click(within(tree).getByRole('button', { name: /main\.tsx/i }));
        expect(onOpenFile).toHaveBeenCalledWith('src/main.tsx');

        // Clicking "Hilos" calls onSwitchToThreads
        await user.click(screen.getByTestId('sidebar-files-to-threads'));
        expect(onSwitchToThreads).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onRightDockFile);
      }
    });
  });
});
