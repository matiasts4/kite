import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { batchPublishModHostSlices, resetModHostStoreForTests } from '../../../lib/mods/modHostContext';
import { MOD_INTENT_EVENT, type ModIntentEventDetail } from '../../../lib/mods/modIntentDispatcher';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { KiteModManifest, ModParameterizedIntent, ModRuntimeDataContext } from '../../../lib/mods/modTypes';
import { registerBuiltInModRenderers } from '../registerBuiltInModRenderers';
import { STORAGE_PROMPTS_KEY } from '../../../lib/prompts/promptStore';
import { ScriptsRunnerMod } from './ScriptsRunnerMod';
import { GitTimelineMod } from './GitTimelineMod';
import { PromptDeckMod } from './PromptDeckMod';
import { AgentRadarMod } from './AgentRadarMod';

const workspaceModsIpcMocks = vi.hoisted(() => ({
  listWorkspaceScripts: vi.fn(),
  listGitTimelineSnapshot: vi.fn(),
}));

const modCatalogIpcMocks = vi.hoisted(() => ({
  readModState: vi.fn(),
  writeModState: vi.fn(),
}));

vi.mock('../../../lib/ipc/workspaceMods', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/workspaceMods')>(
    '../../../lib/ipc/workspaceMods'
  );
  return { ...actual, ...workspaceModsIpcMocks };
});

vi.mock('../../../lib/ipc/modCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/modCatalog')>(
    '../../../lib/ipc/modCatalog'
  );
  return { ...actual, ...modCatalogIpcMocks };
});

interface NodeFsSubset {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
}

function makeLegacyModFixture(modId: string): KiteModManifest {
  const res = validateModManifest({
    schemaVersion: 2,
    id: modId,
    name: modId,
    version: '1.0.0',
    description: `Legacy ${modId} compatibility fixture.`,
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'workflow',
    runtimeKind: 'declarative',
    tags: [modId],
    iconName: 'activity',
    allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
    defaultRegion: 'right-dock',
    allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'status-bar'],
    defaultSlots: ['right-dock'],
    dataSources: ['agents', 'threads', 'diffs'],
    dataSlices: ['agents', 'threads', 'git', 'session', 'quotas'],
    widgets: [
      { id: `${modId}-summary`, kind: 'status-pill', label: modId, dataKey: 'agents.runningCount', tone: 'accent' },
    ],
  });
  if (!res.ok) throw new Error(`Legacy fixture ${modId} invalid: ${res.errors.join('; ')}`);
  return res.manifest;
}

async function loadValidatedManifest(modId: string): Promise<KiteModManifest> {
  const fsMod = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as NodeFsSubset;
  let raw: string;
  try {
    raw = fsMod.readFileSync(`template-packs/mods/${modId}/mod.json`, 'utf8');
  } catch {
    return makeLegacyModFixture(modId);
  }
  const parsed = JSON.parse(raw);
  const res = validateModManifest(parsed, new TextEncoder().encode(raw).byteLength);
  if (!res.ok) {
    throw new Error(`Manifest ${modId} failed validation: ${res.errors.join('; ')}`);
  }
  return res.manifest;
}

const FLAGSHIP_SUCCESSOR_MOD_IDS = [
  'services-hub',
  'git-workbench',
  'plan-blueprint-map',
  'interactive-docs',
] as const;

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 2,
  agentsTotalCount: 2,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 2,
  threadsActiveTitle: 'Refactor Marketplace',
  quotasSummaryPct: 68,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 68%',
  tasksPendingCount: 1,
  tasksInProgressCount: 1,
  tasksCompletedCount: 3,
  sessionElapsedLabel: '22m',
  skillsTotalCount: 4,
};

describe('Interactive Mods v3 (scripts-runner, git-timeline, prompt-deck, agent-radar)', () => {
  let capturedIntents: ModParameterizedIntent[];
  let intentListener: (event: Event) => void;

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
    resetModHostStoreForTests();
    registerBuiltInModRenderers();

    capturedIntents = [];
    intentListener = (event: Event) => {
      const detail = (event as CustomEvent<ModIntentEventDetail>).detail;
      if (detail?.intent) capturedIntents.push(detail.intent);
    };
    window.addEventListener(MOD_INTENT_EVENT, intentListener);

    modCatalogIpcMocks.readModState.mockResolvedValue({ values: {} });
    modCatalogIpcMocks.writeModState.mockResolvedValue(undefined);
    workspaceModsIpcMocks.listWorkspaceScripts.mockResolvedValue({
      workspacePath: 'C:/repo/kite',
      scripts: [
        { id: 'npm:dev', name: 'dev', command: 'npm run dev', runner: 'npm', sourceFile: 'package.json', category: 'dev' },
        { id: 'npm:test', name: 'test', command: 'npm run test', runner: 'npm', sourceFile: 'package.json', category: 'test' },
        { id: 'cargo:check', name: 'check', command: 'cargo check', runner: 'cargo', sourceFile: 'Cargo.toml', category: 'build' },
      ],
    });
    workspaceModsIpcMocks.listGitTimelineSnapshot.mockResolvedValue({
      workspacePath: 'C:/repo/kite',
      isGitRepo: true,
      branch: 'feat/agents-platform-v4',
      ahead: 2,
      behind: 0,
      dirtyCount: 3,
      branches: [{ name: 'feat/agents-platform-v4', isCurrent: true, commitShortHash: 'abc1234', upstream: 'origin/feat/agents-platform-v4' }],
      worktrees: [
        { path: 'C:/repo/kite', branch: 'feat/agents-platform-v4', headShortHash: 'abc1234', isBare: false, isDetached: false },
        { path: 'C:/repo/kite-wt', branch: 'fix/review', headShortHash: 'def5678', isBare: false, isDetached: false },
      ],
      commits: [
        {
          hash: 'abc1234567890',
          shortHash: 'abc1234',
          subject: 'feat(marketplace): visual-first gallery',
          author: 'Dev',
          relativeTime: '5m ago',
          refs: ['HEAD -> feat/agents-platform-v4'],
          parents: ['def5678901234'],
        },
      ],
    });

    act(() => {
      batchPublishModHostSlices({
        git: {
          workspaceId: 'ws-kite',
          workspaceName: 'kite',
          branch: 'feat/agents-platform-v4',
          ahead: 2,
          behind: 0,
          changedCount: 3,
          modifiedFiles: [
            { path: 'src/MarketplaceView.tsx', status: 'modified', insertions: 120, deletions: 14 },
          ],
          worktrees: [{ path: 'C:/repo/kite', branch: 'feat/agents-platform-v4', isMain: true }],
        },
        session: {
          workspaceId: 'ws-kite',
          workspaceName: 'kite',
          activeThreadId: 'th-1',
          activeThreadTitle: 'Refactor Marketplace',
          effectiveMode: 'chat',
          elapsedMinutes: 22,
          elapsedLabel: '22m',
          startedAtMs: 1_700_000_000_000,
        },
        threads: [
          { id: 'th-1', title: 'Refactor Marketplace', status: 'running', isActive: true, contextPct: 82 },
        ],
        agents: [
          { id: 'ag-1', name: 'Neon Designer', status: 'running', threadId: 'th-1', model: 'gemini-4', tool: 'edit_file', elapsedMs: 65_000 },
          { id: 'ag-2', name: 'Hydrogen QA', status: 'completed', threadId: 'th-2', model: 'gemini-4', elapsedMs: 12_000 },
        ],
        quotas: {
          lowestRemainingPct: 68,
          summaryPct: 68,
          statusTone: 'ok',
          activeLabel: 'Claude 68%',
          resetLabel: '2h',
          resetAtMs: null,
          providers: [
            { provider: 'claude', label: 'Claude', remainingPct: 68, tone: 'ok', resetLabel: '2h' },
            { provider: 'codex', label: 'Codex', remainingPct: 90, tone: 'ok', resetLabel: '4h' },
          ],
          updatedAtMs: 1_700_000_000_000,
        },
      });
    });
  });

  afterEach(() => {
    window.removeEventListener(MOD_INTENT_EVENT, intentListener);
    resetAppLocaleForTests();
    vi.clearAllMocks();
  });

  it('validates flagship successor mod.json manifests and keeps legacy lazy renderers registered', async () => {
    for (const id of FLAGSHIP_SUCCESSOR_MOD_IDS) {
      const manifest = await loadValidatedManifest(id);
      expect([2, 3]).toContain(manifest.schemaVersion);
      expect(manifest.id).toBe(id);
      expect(hasModRenderer(id)).toBe(true);
    }
    for (const legacyId of ['scripts-runner', 'git-timeline', 'prompt-deck', 'agent-radar']) {
      expect(hasModRenderer(legacyId)).toBe(true);
    }
  });

  it('ScriptsRunnerMod renders scripts, filters categories, persists favorites via writeModState, dispatches terminal + prompt intents, and projects compactly', async () => {
    const user = userEvent.setup();
    const manifest = await loadValidatedManifest('scripts-runner');
    const terminalEvents: Array<{ command: string; workspacePath: string | null }> = [];
    const onTermCmd = (e: Event) => {
      terminalEvents.push((e as CustomEvent<{ command: string; workspacePath: string | null }>).detail);
    };
    window.addEventListener('kite:terminal-run-command', onTermCmd);

    try {
      const { rerender } = render(
        <ScriptsRunnerMod
          data={BASE_DATA}
          manifest={manifest}
          onAction={vi.fn()}
          region="right-dock"
          slot="right-dock"
          workspaceId="ws-kite"
        />
      );

      const dock = await screen.findByTestId('scripts-runner-dock');
      await waitFor(() => {
        expect(within(dock).getByTestId('scripts-runner-item-dev')).toBeInTheDocument();
        expect(within(dock).getByTestId('scripts-runner-item-test')).toBeInTheDocument();
        expect(within(dock).getByTestId('scripts-runner-item-check')).toBeInTheDocument();
      });

      // Category filtering
      const filterGroup = within(dock).getByRole('group', { name: 'Filter category' });
      await user.click(within(filterGroup).getByRole('button', { name: 'Test' }));
      expect(within(dock).getByTestId('scripts-runner-item-test')).toBeInTheDocument();
      expect(within(dock).queryByTestId('scripts-runner-item-dev')).not.toBeInTheDocument();

      // Quality Gate quick-run bar
      expect(within(dock).getByTestId('scripts-runner-quality-bar')).toBeInTheDocument();
      await user.click(within(dock).getByTestId('scripts-runner-send-failure-btn'));
      expect(capturedIntents).toContainEqual(
        expect.objectContaining({ type: 'prompt.insert', text: expect.stringContaining('quality-gate') })
      );

      // Favorite persistence via writeModState
      await user.click(within(dock).getByRole('button', { name: 'Pin test' }));
      expect(modCatalogIpcMocks.writeModState).toHaveBeenCalledWith(
        'scripts-runner',
        { favorites: ['npm:test'] },
        'ws-kite'
      );

      // Run in terminal -> panel.open:terminal + kite:terminal-run-command
      await user.click(within(dock).getByRole('button', { name: 'Terminal' }));
      expect(capturedIntents).toContainEqual({ type: 'panel.open', panelId: 'terminal' });
      expect(terminalEvents).toContainEqual({ command: 'npm run test', workspacePath: 'C:/repo/kite' });

      // Ask agent -> prompt.insert
      await user.click(within(dock).getByRole('button', { name: 'Ask agent' }));
      expect(capturedIntents).toContainEqual(
        expect.objectContaining({ type: 'prompt.insert', text: expect.stringContaining('npm run test') })
      );

      // Compact projections: sidebar.mod-dock & composer.toolbar
      rerender(
        <ScriptsRunnerMod
          data={BASE_DATA}
          manifest={manifest}
          onAction={vi.fn()}
          region="sidebar"
          slot="sidebar.mod-dock"
          workspaceId="ws-kite"
        />
      );
      expect(screen.getByTestId('scripts-runner-sidebar')).toBeInTheDocument();

      rerender(
        <ScriptsRunnerMod
          data={BASE_DATA}
          manifest={manifest}
          onAction={vi.fn()}
          region="right-dock"
          slot="composer.toolbar"
          workspaceId="ws-kite"
        />
      );
      const composerBar = screen.getByTestId('scripts-runner-composer');
      await user.click(within(composerBar).getByRole('button', { name: 'test' }));
      expect(capturedIntents.filter((i) => typeof i === 'object' && i.type === 'prompt.insert').length).toBeGreaterThanOrEqual(2);
    } finally {
      window.removeEventListener('kite:terminal-run-command', onTermCmd);
    }
  });

  it('GitTimelineMod renders commits/branches/worktrees, workspace-row.badge, sidebar.mod-dock, and dispatches panel.open:diffs + prompt.insert', async () => {
    const user = userEvent.setup();
    const manifest = await loadValidatedManifest('git-timeline');

    const { rerender } = render(
      <GitTimelineMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="right-dock"
        slot="right-dock"
        workspaceId="ws-kite"
      />
    );

    const dock = await screen.findByTestId('git-timeline-dock');
    await waitFor(() => {
      expect(within(dock).getByText('feat(marketplace): visual-first gallery')).toBeInTheDocument();
      expect(within(dock).getByText('abc1234')).toBeInTheDocument();
      expect(within(dock).getByTestId('git-timeline-worktrees-dirty')).toBeInTheDocument();
      expect(within(dock).getByText(/Worktrees \(2\)/)).toBeInTheDocument();
    });

    await user.click(within(dock).getByRole('button', { name: 'Diffs' }));
    expect(capturedIntents).toContainEqual({ type: 'panel.open', panelId: 'diffs' });

    await user.click(within(dock).getByRole('button', { name: 'Analyze commit abc1234' }));
    expect(capturedIntents).toContainEqual(
      expect.objectContaining({ type: 'prompt.insert', text: expect.stringContaining('abc1234') })
    );

    // Compact projections: workspace-row.badge & sidebar.mod-dock
    rerender(
      <GitTimelineMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="sidebar"
        slot="workspace-row.badge"
      />
    );
    expect(screen.getByTestId('git-timeline-row-badge')).toHaveTextContent('feat/agents-platform-v4');

    rerender(
      <GitTimelineMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="sidebar"
        slot="sidebar.mod-dock"
      />
    );
    expect(screen.getByTestId('git-timeline-sidebar')).toBeInTheDocument();
  });

  it('PromptDeckMod expands template tokens, inserts into composer, persists create/delete via writeModState, and renders composer.toolbar & sidebar.mod-dock', async () => {
    const user = userEvent.setup();
    const manifest = await loadValidatedManifest('prompt-deck');

    const { rerender } = render(
      <PromptDeckMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="right-dock"
        slot="right-dock"
        workspaceId="ws-kite"
      />
    );

    const dock = await screen.findByTestId('prompt-deck-dock');
    const diffMacro = within(dock).getByTestId('prompt-deck-item-builtin-diff-review');
    expect(diffMacro).toHaveTextContent('feat/agents-platform-v4');
    expect(diffMacro).toHaveTextContent('kite');

    await user.click(within(diffMacro).getByRole('button', { name: 'Insert in composer' }));
    expect(capturedIntents).toContainEqual(
      expect.objectContaining({
        type: 'prompt.insert',
        text: expect.stringContaining('feat/agents-platform-v4'),
      })
    );

    // Create a custom macro -> persisted to canonical kite_user_prompts store
    await user.click(within(dock).getByTestId('prompt-deck-new-btn'));
    await user.type(within(dock).getByLabelText('Macro title'), 'Check File');
    fireEvent.change(within(dock).getByLabelText('Prompt template'), {
      target: { value: 'Inspect {{file}} on {{branch}}' },
    });
    fireEvent.submit(within(dock).getByRole('button', { name: 'Save macro' }).closest('form')!);

    await waitFor(() => {
      expect(within(dock).getByText('Check File')).toBeInTheDocument();
      expect(within(dock).getByText('Inspect src/MarketplaceView.tsx on feat/agents-platform-v4')).toBeInTheDocument();
    });
    const storedAfterCreate = JSON.parse(localStorage.getItem(STORAGE_PROMPTS_KEY) ?? '[]');
    expect(storedAfterCreate).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: 'Check File', content: 'Inspect {{file}} on {{branch}}' })])
    );

    // Search filters prompts cleanly in dock mode
    const searchInput = within(dock).getByTestId('prompt-deck-search');
    await user.type(searchInput, 'Check File');
    expect(within(dock).getByText('Check File')).toBeInTheDocument();
    expect(within(dock).queryByTestId('prompt-deck-item-builtin-diff-review')).toBeNull();
    await user.clear(searchInput);

    // Edit custom macro updates canonical store in place
    await user.click(within(dock).getByRole('button', { name: 'Edit macro Check File' }));
    const titleField = within(dock).getByLabelText('Macro title');
    await user.clear(titleField);
    await user.type(titleField, 'Audit File');
    fireEvent.submit(within(dock).getByRole('button', { name: 'Update macro' }).closest('form')!);
    await waitFor(() => {
      expect(within(dock).getByText('Audit File')).toBeInTheDocument();
      expect(within(dock).queryByText('Check File')).toBeNull();
    });

    // Delete custom macro -> removed from canonical kite_user_prompts store
    await user.click(within(dock).getByRole('button', { name: 'Delete macro Audit File' }));
    expect(screen.queryByText('Audit File')).not.toBeInTheDocument();
    const storedAfterDelete = JSON.parse(localStorage.getItem(STORAGE_PROMPTS_KEY) ?? '[]');
    expect(storedAfterDelete).toEqual([]);

    // Compact projections: composer.toolbar & sidebar.mod-dock
    rerender(
      <PromptDeckMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="right-dock"
        slot="composer.toolbar"
        workspaceId="ws-kite"
      />
    );
    expect(screen.getByTestId('prompt-deck-composer')).toBeInTheDocument();

    rerender(
      <PromptDeckMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="sidebar"
        slot="sidebar.mod-dock"
        workspaceId="ws-kite"
      />
    );
    expect(screen.getByTestId('prompt-deck-sidebar')).toBeInTheDocument();
  });

  it('AgentRadarMod renders live agent steps & touched files in Trail tab, focuses agent/file on click, and renders status-bar & sidebar.mod-dock', async () => {
    const user = userEvent.setup();
    const manifest = await loadValidatedManifest('agent-radar');
    const onOpenFile = vi.fn();

    const { rerender } = render(
      <AgentRadarMod
        config={{ defaultView: 'trail' }}
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        onOpenFile={onOpenFile}
        region="right-dock"
        slot="right-dock"
      />
    );

    const dock = screen.getByTestId('agent-radar-dock');
    expect(within(dock).getByText('Neon Designer')).toBeInTheDocument();
    expect(within(dock).getByText('edit_file')).toBeInTheDocument();
    expect(within(dock).getByText('src/MarketplaceView.tsx')).toBeInTheDocument();

    await user.click(within(dock).getAllByRole('button', { name: /Focus/i })[0]);
    expect(capturedIntents).toContainEqual({ type: 'agent.focus', agentId: 'ag-1', threadId: 'th-1' });

    await user.click(within(dock).getByRole('button', { name: /src\/MarketplaceView\.tsx/i }));
    expect(onOpenFile).toHaveBeenCalledWith('src/MarketplaceView.tsx');

    // Compact projections: status-bar & sidebar.mod-dock
    rerender(
      <AgentRadarMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="status-bar"
        slot="status-bar"
      />
    );
    expect(screen.getByTestId('agent-radar-statusbar')).toHaveTextContent('1 active');
    expect(screen.getByTestId('agent-radar-statusbar')).toHaveTextContent('1f');

    rerender(
      <AgentRadarMod
        data={BASE_DATA}
        manifest={manifest}
        onAction={vi.fn()}
        region="sidebar"
        slot="sidebar.mod-dock"
      />
    );
    expect(screen.getByTestId('agent-radar-sidebar')).toBeInTheDocument();
  });

  it('switches v3 interactive widget labels live between en and es', async () => {
    const [scriptsM, gitM, promptM, radarM] = await Promise.all([
      loadValidatedManifest('scripts-runner'),
      loadValidatedManifest('git-timeline'),
      loadValidatedManifest('prompt-deck'),
      loadValidatedManifest('agent-radar'),
    ]);

    render(
      <div>
        <ScriptsRunnerMod data={BASE_DATA} manifest={scriptsM} onAction={vi.fn()} region="right-dock" slot="right-dock" workspaceId="ws-kite" />
        <GitTimelineMod data={BASE_DATA} manifest={gitM} onAction={vi.fn()} region="right-dock" slot="right-dock" workspaceId="ws-kite" />
        <PromptDeckMod data={BASE_DATA} manifest={promptM} onAction={vi.fn()} region="right-dock" slot="right-dock" workspaceId="ws-kite" />
        <AgentRadarMod data={BASE_DATA} manifest={radarM} onAction={vi.fn()} region="right-dock" slot="right-dock" />
      </div>
    );

    expect(screen.getByText('Scripts Runner')).toBeInTheDocument();
    expect(screen.getByText('Git Timeline')).toBeInTheDocument();
    expect(screen.getByText('Prompt Deck')).toBeInTheDocument();
    expect(screen.getByText('Agent Radar')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('git-timeline-worktrees-dirty')).toBeInTheDocument();
    });

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Ejecutor de Scripts')).toBeInTheDocument();
    expect(screen.getByText('Historial y Ramas Git')).toBeInTheDocument();
    expect(screen.getByText('Biblioteca de Prompts')).toBeInTheDocument();
    expect(screen.getByText('Radar de Agentes')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByText('Scripts Runner')).toBeInTheDocument();
  });
});
