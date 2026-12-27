import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import gitWorkbenchManifest from '../../../../template-packs/mods/git-workbench/mod.json';
import {
  getShared,
  resetExtensionSharedBusForTests,
} from '../../../lib/extensions/extensionSharedBus';
import { deriveLegacyModRuntimeData } from '../../../lib/mods/modHostContext';
import { MOD_INSERT_PROMPT_EVENT } from '../../../lib/mods/modIntentDispatcher';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';

const mockGetGitCommitDetail = vi.fn();
const mockRunGitWorkbenchAction = vi.fn();
const mockGetGitPrSummary = vi.fn();
const mockListGitTimelineSnapshot = vi.fn();

const mockGitSlice = vi.hoisted(() => ({
  value: {
    workspaceId: 'ws-1',
    workspaceName: 'kite',
    branch: 'feat/git-workbench',
    ahead: 2,
    behind: 1,
    changedCount: 3,
    modifiedFiles: [
      { path: 'src/quota.ts', status: 'M', insertions: 14, deletions: 4 },
      { path: 'src/router.ts', status: 'M', insertions: 11, deletions: 3 },
    ],
    worktrees: [{ path: 'C:/repo/kite', branch: 'feat/git-workbench', isMain: true }],
  },
}));

vi.mock('../../../lib/ipc/gitWorkbench', () => ({
  getGitCommitDetail: (...args: unknown[]) => mockGetGitCommitDetail(...args),
  runGitWorkbenchAction: (...args: unknown[]) => mockRunGitWorkbenchAction(...args),
  getGitPrSummary: (...args: unknown[]) => mockGetGitPrSummary(...args),
}));

vi.mock('../../../lib/ipc/workspaceMods', () => ({
  listGitTimelineSnapshot: (...args: unknown[]) => mockListGitTimelineSnapshot(...args),
}));

vi.mock('../../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: () => mockGitSlice.value,
}));

import { DIFFS_REQUESTED_PATCH_KEY, GitWorkbenchMod } from './GitWorkbenchMod';
import { formatCompactRelativeTime } from './GitWorkbenchCompactViews';

const SAMPLE_SNAPSHOT = {
  workspacePath: 'C:/repo/kite',
  isGitRepo: true,
  branch: 'feat/git-workbench',
  ahead: 2,
  behind: 1,
  dirtyCount: 3,
  branches: [{ name: 'feat/git-workbench', isCurrent: true }],
  worktrees: [{ path: 'C:/repo/kite', branch: 'feat/git-workbench', isBare: false, isDetached: false }],
  commits: [
    {
      hash: 'aaaa1111bbbb2222',
      shortHash: 'aaaa111',
      subject: 'Merge feat/graph into main',
      author: 'Ada',
      relativeTime: '5 minutes ago',
      refs: ['HEAD -> main', 'origin/main'],
      parents: ['cccc3333dddd4444', 'bbbb2222cccc3333'],
    },
    {
      hash: 'bbbb2222cccc3333',
      shortHash: 'bbbb222',
      subject: 'Add multi-lane SVG renderer',
      author: 'Grace',
      relativeTime: '1 hour ago',
      refs: ['feat/graph'],
      parents: ['cccc3333dddd4444'],
    },
    {
      hash: 'cccc3333dddd4444',
      shortHash: 'cccc333',
      subject: 'Initial workbench scaffold',
      author: 'Ada',
      relativeTime: '2 hours ago',
      refs: ['tag: v1.0.0'],
      parents: [],
    },
  ],
};

const SAMPLE_DETAIL = {
  hash: 'bbbb2222cccc3333',
  shortHash: 'bbbb222',
  subject: 'Add multi-lane SVG renderer',
  body: 'Implements deterministic lane allocation and Bezier merge paths.',
  authorName: 'Grace',
  authorEmail: 'grace@example.com',
  authoredIso: '2026-12-16T18:00:00Z',
  relativeTime: '1 hour ago',
  parents: ['cccc3333dddd4444'],
  files: [
    { path: 'src/components/mods/widgets/gitGraphLayout.ts', additions: 142, deletions: 0, isBinary: false },
    { path: 'src/components/mods/widgets/GitWorkbenchMod.tsx', additions: 88, deletions: 12, isBinary: false },
  ],
  patch: 'diff --git a/src/components/mods/widgets/gitGraphLayout.ts b/src/components/mods/widgets/gitGraphLayout.ts\n+export function computeGitGraphLayout() {}',
  patchTruncated: false,
};

const SAMPLE_PR = {
  available: true,
  unavailableReason: null,
  number: 42,
  title: 'feat(mods): add Git Graph & PR Workbench',
  url: 'https://github.com/kite/kite/pull/42',
  state: 'OPEN',
  headRefName: 'feat/git-workbench',
  baseRefName: 'main',
  authorLogin: 'ada',
  body: 'Adds multi-lane SVG graph and unified PR review board.',
  commentCount: 3,
  reviewThreadCount: 3,
  unresolvedThreadCount: 2,
  checks: [
    { name: 'vitest-unit', status: 'completed', conclusion: 'success', detailsUrl: null },
    { name: 'verify-design', status: 'completed', conclusion: 'failure', detailsUrl: 'https://ci.example/run/1' },
    { name: 'cargo-check', status: 'in_progress', conclusion: null, detailsUrl: null },
  ],
  files: [
    { path: 'src/components/mods/widgets/GitWorkbenchMod.tsx', additions: 210, deletions: 0 },
    { path: 'template-packs/mods/git-workbench/mod.json', additions: 72, deletions: 0 },
  ],
};

function makeProps(overrides: Partial<ModRendererProps> = {}): ModRendererProps {
  return {
    manifest: gitWorkbenchManifest as unknown as ModRendererProps['manifest'],
    region: 'right-dock',
    slot: 'right-dock',
    data: deriveLegacyModRuntimeData(),
    onAction: vi.fn(),
    ...overrides,
  };
}

describe('GitWorkbenchMod (Option C + D)', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
    mockGitSlice.value.modifiedFiles = [
      { path: 'src/quota.ts', status: 'M', insertions: 14, deletions: 4 },
      { path: 'src/router.ts', status: 'M', insertions: 11, deletions: 3 },
    ];
    mockListGitTimelineSnapshot.mockResolvedValue(SAMPLE_SNAPSHOT);
    mockGetGitCommitDetail.mockResolvedValue(SAMPLE_DETAIL);
    mockRunGitWorkbenchAction.mockResolvedValue({
      ok: true,
      action: 'checkout',
      targetRef: 'feat/graph',
      stdout: 'Switched to branch feat/graph',
      stderr: '',
      exitCode: 0,
      summary: 'Switched to branch feat/graph',
    });
    mockGetGitPrSummary.mockResolvedValue(SAMPLE_PR);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('formats verbose git relative timestamps concisely', () => {
    expect(formatCompactRelativeTime('39 seconds ago')).toBe('39s');
    expect(formatCompactRelativeTime('2 minutes ago')).toBe('2m');
    expect(formatCompactRelativeTime('1 hour ago')).toBe('1h');
    expect(formatCompactRelativeTime('3 days ago')).toBe('3d');
    expect(formatCompactRelativeTime('just now')).toBe('now');
    expect(formatCompactRelativeTime('1 month ago')).toBe('1mo');
  });

  it('renders 2-tab header, integrated dashed Working Tree row with diff stats, compact timestamps, and split Commit Inspector', async () => {
    const onAction = vi.fn();
    render(<GitWorkbenchMod {...makeProps({ onAction })} />);

    await waitFor(() => {
      expect(screen.getByTestId('gw-graph-svg')).toBeTruthy();
      expect(screen.getByTestId('gw-tab-history')).toBeTruthy();
      expect(screen.getByTestId('gw-tab-pr').textContent).toContain('PR #42');
    });

    // Integrated Working Tree node on SVG graph + diff stats summary
    const wtSvgCircle = screen.getByTestId('gw-graph-svg').querySelector('.gw-node-wt');
    const wtSvgConnector = screen.getByTestId('gw-graph-svg').querySelector('.gw-wt-connector');
    expect(wtSvgCircle).toBeTruthy();
    expect(wtSvgConnector).toBeTruthy();

    const wtRow = screen.getByTestId('gw-working-tree-card');
    expect(wtRow.textContent).toContain('Working Tree');
    expect(wtRow.textContent).toContain('3 modified files');
    expect(wtRow.textContent).toContain('+25');
    expect(wtRow.textContent).toContain('-7');

    // Ref badges & compact relative time on commit rows
    expect(screen.getByText('HEAD -> main')).toBeTruthy();
    expect(screen.getByText('feat/graph')).toBeTruthy();
    expect(screen.getByText('v1.0.0')).toBeTruthy();
    expect(screen.getByText('5m')).toBeTruthy();
    expect(screen.getByText('1h')).toBeTruthy();
    expect(screen.getByText('2h')).toBeTruthy();
    expect(screen.getByText('3 commits')).toBeTruthy();

    // Open split Commit Inspector and verify Diffs handoff
    fireEvent.click(screen.getByTestId('gw-commit-row-bbbb222'));
    await waitFor(() => {
      expect(mockGetGitCommitDetail).toHaveBeenCalledWith('C:/repo/kite', 'bbbb2222cccc3333');
      expect(screen.getByTestId('gw-commit-detail-pane')).toBeTruthy();
      expect(screen.getByTestId('gw-open-in-diffs-btn')).toBeTruthy();
    });

    expect(screen.getByTestId('gw-commit-detail-pane').textContent).toContain('parents cccc333');

    fireEvent.click(screen.getByTestId('gw-open-in-diffs-btn'));
    const sharedPatch = getShared<{
      title: string;
      commitHash: string;
      filePath?: string;
      patch: string;
    }>(DIFFS_REQUESTED_PATCH_KEY);
    expect(sharedPatch).toEqual({
      title: 'bbbb222: Add multi-lane SVG renderer',
      commitHash: 'bbbb2222cccc3333',
      filePath: 'src/components/mods/widgets/gitGraphLayout.ts',
      patch: SAMPLE_DETAIL.patch,
    });
    expect(onAction).toHaveBeenCalledWith('panel.open:diffs');
  });

  it('guards contextual Checkout/Merge/Rebase inside inspector and Stash inside Actions dropdown', async () => {
    render(<GitWorkbenchMod {...makeProps()} />);
    await waitFor(() => expect(screen.getByTestId('gw-commit-row-bbbb222')).toBeTruthy());

    // Actions dropdown opens, closes on Escape, and triggers guarded Stash
    const actionsBtn = screen.getByTestId('gw-actions-menu-btn');
    fireEvent.click(actionsBtn);
    expect(screen.getByTestId('gw-action-stash')).toBeTruthy();
    expect(screen.getByTestId('gw-action-stash-pop')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('gw-action-stash')).toBeNull();

    fireEvent.click(actionsBtn);
    fireEvent.click(screen.getByTestId('gw-action-stash'));
    expect(mockRunGitWorkbenchAction).not.toHaveBeenCalled();
    expect(screen.getByTestId('gw-action-confirm-card').textContent).toContain('Confirm Stash');
    fireEvent.click(screen.getByTestId('gw-action-cancel-btn'));
    expect(screen.queryByTestId('gw-action-confirm-card')).toBeNull();

    // Outside click closes menu
    fireEvent.click(actionsBtn);
    expect(screen.getByTestId('gw-action-stash')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('gw-action-stash')).toBeNull();

    // Select feature commit -> contextual Checkout/Merge/Rebase live in inspector header
    fireEvent.click(screen.getByTestId('gw-commit-row-bbbb222'));
    await waitFor(() => expect(screen.getByTestId('gw-action-checkout')).toBeTruthy());

    fireEvent.click(screen.getByTestId('gw-action-checkout'));
    expect(mockRunGitWorkbenchAction).not.toHaveBeenCalled();
    expect(screen.getByTestId('gw-action-confirm-card').textContent).toContain('Confirm Checkout');
    expect(screen.getByTestId('gw-action-confirm-card').textContent).toContain('feat/graph');

    fireEvent.click(screen.getByTestId('gw-action-confirm-btn'));
    await waitFor(() => {
      expect(mockRunGitWorkbenchAction).toHaveBeenCalledWith(
        'C:/repo/kite',
        'checkout',
        'feat/graph',
        null
      );
      expect(screen.getByTestId('gw-action-feedback').textContent).toContain(
        'Switched to branch feat/graph'
      );
    });

    // Cancel path on Merge & Rebase never calls IPC
    mockRunGitWorkbenchAction.mockClear();
    fireEvent.click(screen.getByTestId('gw-action-merge'));
    expect(screen.getByTestId('gw-action-confirm-card').textContent).toContain('Confirm Merge');
    fireEvent.click(screen.getByTestId('gw-action-cancel-btn'));

    fireEvent.click(screen.getByTestId('gw-action-rebase'));
    expect(screen.getByTestId('gw-action-confirm-card').textContent).toContain('Confirm Rebase');
    fireEvent.click(screen.getByTestId('gw-action-cancel-btn'));
    expect(mockRunGitWorkbenchAction).not.toHaveBeenCalled();
  });

  it('dispatches Review prompt from Working Tree row, filters commits (hiding WT row), navigates via keyboard, and dispatches Explain commit', async () => {
    const promptEvents: CustomEvent[] = [];
    const listener = (e: Event) => promptEvents.push(e as CustomEvent);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, listener);

    try {
      mockGitSlice.value.modifiedFiles = [];
      render(<GitWorkbenchMod {...makeProps()} />);
      await waitFor(() => expect(screen.getByTestId('gw-working-tree-card')).toBeTruthy());

      // Omits +0 -0 summary when modifiedFiles has zero stats
      expect(screen.getByTestId('gw-working-tree-card').textContent).not.toContain('+0');

      fireEvent.click(screen.getByTestId('gw-working-tree-ask-agent-btn'));
      expect(promptEvents).toHaveLength(1);
      expect(promptEvents[0].detail.text).toContain('3 uncommitted change(s)');

      // Filter commits hides Working Tree row and narrows count
      const filterInput = screen.getByTestId('gw-commit-filter-input');
      fireEvent.change(filterInput, { target: { value: 'multi-lane' } });
      expect(screen.queryByTestId('gw-working-tree-card')).toBeNull();
      expect(screen.getByTestId('gw-commit-row-bbbb222')).toBeTruthy();
      expect(screen.queryByTestId('gw-commit-row-aaaa111')).toBeNull();
      expect(screen.getByText('1 commit')).toBeTruthy();

      fireEvent.keyDown(filterInput, { key: 'Escape' });
      expect(screen.getByTestId('gw-working-tree-card')).toBeTruthy();
      expect(screen.getByTestId('gw-commit-row-aaaa111')).toBeTruthy();

      // Keyboard navigation + Explain commit prompt dispatch + Escape close
      const list = screen.getByTestId('gw-commit-list');
      fireEvent.keyDown(list, { key: 'ArrowDown' });
      await waitFor(() =>
        expect(mockGetGitCommitDetail).toHaveBeenCalledWith('C:/repo/kite', 'aaaa1111bbbb2222')
      );
      fireEvent.keyDown(list, { key: 'ArrowDown' });
      await waitFor(() => expect(screen.getByTestId('gw-commit-ask-agent-btn')).toBeTruthy());

      fireEvent.click(screen.getByTestId('gw-commit-ask-agent-btn'));
      expect(promptEvents).toHaveLength(2);
      expect(promptEvents[1].detail.text).toContain('bbbb222');

      fireEvent.keyDown(list, { key: 'Escape' });
      expect(screen.queryByTestId('gw-commit-detail-pane')).toBeNull();
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, listener);
    }
  });

  it('renders unified PR #42 review board with inline Fix with agent, Address in thread, and DiffsView file handoff', async () => {
    const onAction = vi.fn();
    const promptEvents: CustomEvent[] = [];
    const listener = (e: Event) => promptEvents.push(e as CustomEvent);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, listener);

    try {
      render(<GitWorkbenchMod {...makeProps({ onAction })} />);
      await waitFor(() => expect(screen.getByTestId('gw-tab-pr').textContent).toContain('PR #42'));

      fireEvent.click(screen.getByTestId('gw-tab-pr'));
      const board = screen.getByTestId('gw-pr-board');
      expect(board).toBeTruthy();
      expect(board.textContent).toContain('feat(mods): add Git Graph & PR Workbench');
      expect(board.textContent).toContain('Open');
      expect(board.textContent).toContain('1/3 passing');
      expect(board.textContent).toContain('Unresolved review · 2');
      expect(board.textContent).toContain('Changed files · 2');

      // Single inline Fix with agent button on first failing check
      const fixBtns = screen.getAllByTestId('gw-fix-ci-btn');
      expect(fixBtns).toHaveLength(1);
      expect(fixBtns[0].textContent).toContain('Fix with agent');
      fireEvent.click(fixBtns[0]);
      expect(promptEvents).toHaveLength(1);
      expect(promptEvents[0].detail.text).toContain('verify-design (failure)');

      // Address in thread button on unresolved review card
      fireEvent.click(screen.getByTestId('gw-send-unresolved-btn'));
      expect(promptEvents).toHaveLength(2);
      expect(promptEvents[1].detail.text).toContain('2 unresolved review thread(s)');

      // Clicking changed file hands off to DiffsView
      fireEvent.click(screen.getByText('template-packs/mods/git-workbench/mod.json'));
      const prPatch = getShared<{ title: string; filePath: string }>(DIFFS_REQUESTED_PATCH_KEY);
      expect(prPatch?.filePath).toBe('template-packs/mods/git-workbench/mod.json');
      expect(onAction).toHaveBeenCalledWith('panel.open:diffs');
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, listener);
    }
  });

  it('shows a graceful offline empty state when PR summary is unavailable', async () => {
    mockGetGitPrSummary.mockResolvedValue({
      available: false,
      unavailableReason: 'gh CLI is not authenticated',
      number: null,
      title: null,
      url: null,
      state: null,
      headRefName: null,
      baseRefName: null,
      authorLogin: null,
      body: null,
      commentCount: 0,
      reviewThreadCount: 0,
      unresolvedThreadCount: 0,
      checks: [],
      files: [],
    });

    render(<GitWorkbenchMod {...makeProps()} />);
    await waitFor(() => expect(mockGetGitPrSummary).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('gw-tab-pr'));
    expect(screen.getByText('No pull request available')).toBeTruthy();
    expect(screen.getByText('gh CLI is not authenticated')).toBeTruthy();
  });

  it('renders refined status-bar chip, sidebar card, and upward popover views', async () => {
    const onOpenInDock = vi.fn();
    const promptEvents: CustomEvent[] = [];
    const listener = (e: Event) => promptEvents.push(e as CustomEvent);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, listener);

    try {
      const { rerender } = render(
        <GitWorkbenchMod {...makeProps({ region: 'status-bar', slot: 'status-bar' })} />
      );
      await waitFor(() => expect(screen.getByTestId('git-workbench-statusbar')).toBeTruthy());
      expect(screen.getByTestId('git-workbench-statusbar').textContent).toContain('*3');

      rerender(
        <GitWorkbenchMod {...makeProps({ region: 'sidebar', slot: 'sidebar.mod-dock' })} />
      );
      const sidebar = screen.getByTestId('git-workbench-sidebar');
      expect(sidebar.textContent).toContain('feat/git-workbench');
      expect(sidebar.textContent).toContain('3 uncommitted files');
      expect(sidebar.textContent).toContain('Review');

      rerender(
        <GitWorkbenchMod
          {...makeProps({ region: 'status-bar', slot: 'titlebar.pill', onOpenInDock })}
        />
      );
      await waitFor(() => expect(screen.getByTestId('git-workbench-popover')).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId('gw-popover-pr-card')).toBeTruthy());
      expect(screen.getByTestId('gw-popover-pr-card').textContent).toContain('PR #42');
      expect(screen.getByTestId('gw-popover-pr-card').textContent).toContain('1 failing CI');
      expect(screen.getByTestId('gw-popover-pr-card').textContent).toContain('2 unresolved');
      expect(screen.getByTestId('git-workbench-popover').textContent).toContain('3 uncommitted files');

      fireEvent.click(screen.getByTestId('gw-popover-ask-agent-btn'));
      expect(promptEvents).toHaveLength(1);
      expect(promptEvents[0].detail.text).toContain('3 uncommitted change(s)');

      fireEvent.click(screen.getByTestId('gw-popover-open-workbench-btn'));
      expect(onOpenInDock).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, listener);
    }
  });

  it('validates template-packs/mods/git-workbench/mod.json against schema v3', () => {
    const rawSize = new TextEncoder().encode(JSON.stringify(gitWorkbenchManifest)).length;
    const result = validateModManifest(gitWorkbenchManifest, rawSize);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.schemaVersion).toBe(3);
      expect(result.manifest.id).toBe('git-workbench');
      expect(result.manifest.overlay?.kind).toBe('dialog');
      expect(result.manifest.overlay?.widthPx).toBe(920);
      expect(result.manifest.overlay?.heightPx).toBe(620);
      expect(result.manifest.paletteCommands).toHaveLength(2);
    }
  });
});
