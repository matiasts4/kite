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

vi.mock('../../../lib/ipc/gitWorkbench', () => ({
  getGitCommitDetail: (...args: unknown[]) => mockGetGitCommitDetail(...args),
  runGitWorkbenchAction: (...args: unknown[]) => mockRunGitWorkbenchAction(...args),
  getGitPrSummary: (...args: unknown[]) => mockGetGitPrSummary(...args),
}));

vi.mock('../../../lib/ipc/workspaceMods', () => ({
  listGitTimelineSnapshot: (...args: unknown[]) => mockListGitTimelineSnapshot(...args),
}));

vi.mock('../../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: () => ({
    workspaceId: 'ws-1',
    workspaceName: 'kite',
    branch: 'feat/git-workbench',
    ahead: 2,
    behind: 1,
    changedCount: 3,
    modifiedFiles: [],
    worktrees: [{ path: 'C:/repo/kite', branch: 'feat/git-workbench', isMain: true }],
  }),
}));

import { DIFFS_REQUESTED_PATCH_KEY, GitWorkbenchMod } from './GitWorkbenchMod';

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
      relativeTime: '5m ago',
      refs: ['HEAD -> main', 'origin/main'],
      parents: ['cccc3333dddd4444', 'bbbb2222cccc3333'],
    },
    {
      hash: 'bbbb2222cccc3333',
      shortHash: 'bbbb222',
      subject: 'Add multi-lane SVG renderer',
      author: 'Grace',
      relativeTime: '1h ago',
      refs: ['feat/graph'],
      parents: ['cccc3333dddd4444'],
    },
    {
      hash: 'cccc3333dddd4444',
      shortHash: 'cccc333',
      subject: 'Initial workbench scaffold',
      author: 'Ada',
      relativeTime: '2h ago',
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
  relativeTime: '1h ago',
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
  body: 'Adds multi-lane SVG graph and PR triage tabs.',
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

describe('GitWorkbenchMod', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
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

  it('renders multi-lane SVG graph, ref badges, and opens split commit inspector with DiffsView handoff', async () => {
    const onAction = vi.fn();
    render(<GitWorkbenchMod {...makeProps({ onAction })} />);

    await waitFor(() => {
      expect(screen.getByTestId('gw-graph-svg')).toBeTruthy();
      expect(screen.getByText('Merge feat/graph into main')).toBeTruthy();
    });

    expect(screen.getByText('HEAD -> main')).toBeTruthy();
    expect(screen.getByText('feat/graph')).toBeTruthy();
    expect(screen.getByText('v1.0.0')).toBeTruthy();

    // Click commit row to open split commit-details inspector
    fireEvent.click(screen.getByTestId('gw-commit-row-bbbb222'));

    await waitFor(() => {
      expect(mockGetGitCommitDetail).toHaveBeenCalledWith('C:/repo/kite', 'bbbb2222cccc3333');
      expect(screen.getByTestId('gw-commit-detail-pane')).toBeTruthy();
      expect(screen.getByTestId('gw-open-in-diffs-btn')).toBeTruthy();
    });

    // Click Open in DiffsView -> publishes to extensionSharedBus + dispatches panel.open:diffs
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

  it('guards git actions behind an inline confirmation card before calling runGitWorkbenchAction', async () => {
    render(<GitWorkbenchMod {...makeProps()} />);
    await waitFor(() => expect(screen.getByTestId('gw-commit-row-bbbb222')).toBeTruthy());

    // Select feature commit so default targetRef picks feat/graph
    fireEvent.click(screen.getByTestId('gw-commit-row-bbbb222'));
    await waitFor(() => expect(screen.getByTestId('gw-commit-detail-pane')).toBeTruthy());

    // Clicking Checkout must NOT execute immediately
    fireEvent.click(screen.getByTestId('gw-action-checkout'));
    expect(mockRunGitWorkbenchAction).not.toHaveBeenCalled();

    const confirmCard = screen.getByTestId('gw-action-confirm-card');
    expect(confirmCard.textContent).toContain('Confirm Checkout');
    expect(confirmCard.textContent).toContain('feat/graph');

    // Confirm executes the IPC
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

    // Cancel path on Rebase never calls IPC
    mockRunGitWorkbenchAction.mockClear();
    fireEvent.click(screen.getByTestId('gw-action-rebase'));
    expect(screen.getByTestId('gw-action-confirm-card').textContent).toContain('Confirm Rebase');
    fireEvent.click(screen.getByTestId('gw-action-cancel-btn'));
    expect(screen.queryByTestId('gw-action-confirm-card')).toBeNull();
    expect(mockRunGitWorkbenchAction).not.toHaveBeenCalled();
  });

  it('renders PR Overview, Comments, Checks, and Files tabs with agent dispatch and DiffsView handoff', async () => {
    const onAction = vi.fn();
    const promptEvents: CustomEvent[] = [];
    const listener = (e: Event) => promptEvents.push(e as CustomEvent);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, listener);

    try {
      render(<GitWorkbenchMod {...makeProps({ onAction })} />);
      await waitFor(() => expect(mockGetGitPrSummary).toHaveBeenCalled());

      // PR Overview
      fireEvent.click(screen.getByRole('tab', { name: /PR Overview/ }));
      expect(screen.getByTestId('gw-pr-overview')).toBeTruthy();
      expect(screen.getByText('feat(mods): add Git Graph & PR Workbench')).toBeTruthy();

      // PR Comments -> Send 2 unresolved to agent
      fireEvent.click(screen.getByRole('tab', { name: /PR Comments/ }));
      const sendBtn = screen.getByTestId('gw-send-unresolved-btn');
      expect(sendBtn.textContent).toContain('Send 2 unresolved to agent');
      fireEvent.click(sendBtn);

      expect(promptEvents).toHaveLength(1);
      expect(promptEvents[0].detail.text).toContain('PR #42');
      expect(promptEvents[0].detail.text).toContain('2 unresolved review thread(s)');

      // PR Checks -> Fix failing CI with agent
      fireEvent.click(screen.getByRole('tab', { name: /PR Checks/ }));
      const fixCiBtn = screen.getByTestId('gw-fix-ci-btn');
      expect(fixCiBtn.textContent).toContain('Fix failing CI with agent');
      fireEvent.click(fixCiBtn);

      expect(promptEvents).toHaveLength(2);
      expect(promptEvents[1].detail.text).toContain('verify-design (failure)');

      // PR Files -> DiffsView handoff
      fireEvent.click(screen.getByRole('tab', { name: /PR Files/ }));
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

    fireEvent.click(screen.getByRole('tab', { name: /PR Overview/ }));
    expect(screen.getByText('No pull request available')).toBeTruthy();
    expect(screen.getByText('gh CLI is not authenticated')).toBeTruthy();
  });

  it('renders compact status-bar and sidebar projections outside right-dock', async () => {
    const { rerender } = render(
      <GitWorkbenchMod {...makeProps({ region: 'status-bar', slot: 'status-bar' })} />
    );
    await waitFor(() => expect(screen.getByTestId('git-workbench-statusbar')).toBeTruthy());
    expect(screen.getByTestId('git-workbench-statusbar').textContent).toContain('feat/git-workbench');

    rerender(
      <GitWorkbenchMod {...makeProps({ region: 'sidebar', slot: 'sidebar.mod-dock' })} />
    );
    expect(screen.getByTestId('git-workbench-sidebar')).toBeTruthy();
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
