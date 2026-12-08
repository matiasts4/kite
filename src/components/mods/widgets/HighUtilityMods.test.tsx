import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { batchPublishModHostSlices, resetModHostStoreForTests } from '../../../lib/mods/modHostContext';
import { MOD_INTENT_EVENT, dispatchModIntent, type ModIntentEventDetail } from '../../../lib/mods/modIntentDispatcher';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { KiteModManifest, ModRuntimeDataContext } from '../../../lib/mods/modTypes';
import { DeclarativeModRenderer } from '../DeclarativeModRenderer';
import { registerBuiltInModRenderers } from '../registerBuiltInModRenderers';
import { ApprovalsTriageMod } from './ApprovalsTriageMod';
import { LocalPortsWatcherMod } from './LocalPortsWatcherMod';
import { SwarmMiniTreeMod } from './SwarmMiniTreeMod';

interface NodeFsSubset {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
  mkdtempSync: (prefix: string) => string;
  rmSync: (target: string, opts: { recursive: boolean; force: boolean }) => void;
}
interface NodeOsSubset { tmpdir: () => string; }
interface NodePathSubset { join: (...parts: string[]) => string; }

async function loadNodeModules(): Promise<{ fs: NodeFsSubset; os: NodeOsSubset; path: NodePathSubset }> {
  const [fsMod, osMod, pathMod] = await Promise.all([
    import(/* @vite-ignore */ ['node', 'fs'].join(':')),
    import(/* @vite-ignore */ ['node', 'os'].join(':')),
    import(/* @vite-ignore */ ['node', 'path'].join(':')),
  ]);
  return { fs: fsMod as NodeFsSubset, os: osMod as NodeOsSubset, path: pathMod as NodePathSubset };
}

const NEW_V2_MOD_IDS = [
  'approvals-triage', 'git-worktree-pulse', 'swarm-mini-tree',
  'quality-gate-pulse', 'context-cost-meter', 'local-ports-watcher',
] as const;

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite', workspaceChangedCount: 3, agentsTotalCount: 3, agentsRunningCount: 2,
  agentsNeedsYouCount: 1, threadsTotalCount: 4, threadsActiveTitle: 'Hilo principal',
  quotasSummaryPct: 18, quotasStatusTone: 'danger', quotasActiveLabel: 'Claude 18%',
  tasksPendingCount: 2, tasksInProgressCount: 1, tasksCompletedCount: 4,
  sessionElapsedLabel: '14m', skillsTotalCount: 5,
};

async function loadValidatedManifest(modId: string): Promise<KiteModManifest> {
  const { fs } = await loadNodeModules();
  const raw = fs.readFileSync(`template-packs/mods/${modId}/mod.json`, 'utf8');
  const parsed = JSON.parse(raw);
  const byteLen = new TextEncoder().encode(raw).byteLength;
  const res = validateModManifest(parsed, byteLen);
  if (!res.ok) {
    throw new Error(`Manifest ${modId} failed validation: ${res.errors.join('; ')}`);
  }
  return res.manifest;
}

describe('High-Utility v2 Mod Packs & Interactive Widgets (S7 / T12-T13)', () => {
  let capturedIntents: ModIntentEventDetail[];
  let intentListener: (event: Event) => void;

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
    resetModHostStoreForTests();
    registerBuiltInModRenderers();
    capturedIntents = [];
    intentListener = (event: Event) => {
      const detail = (event as CustomEvent<ModIntentEventDetail>).detail;
      if (detail) capturedIntents.push(detail);
    };
    window.addEventListener(MOD_INTENT_EVENT, intentListener);
  });

  afterEach(() => {
    window.removeEventListener(MOD_INTENT_EVENT, intentListener);
    resetAppLocaleForTests();
    vi.restoreAllMocks();
  });

  it('validates all 6 curated v2 mod.json manifests via validateModManifest and registers lazy renderers', async () => {
    for (const id of NEW_V2_MOD_IDS) {
      const manifest = await loadValidatedManifest(id);
      expect(manifest.schemaVersion).toBe(2);
      expect(manifest.id).toBe(id);
      expect(manifest.allowedSlots && manifest.allowedSlots.length).toBeGreaterThan(0);
      expect(manifest.defaultSlots && manifest.defaultSlots.length).toBeGreaterThan(0);
      expect(manifest.dataSlices && manifest.dataSlices.length).toBeGreaterThan(0);
    }

    const approvals = await loadValidatedManifest('approvals-triage');
    expect(approvals.allowedSlots).toEqual(['sidebar.top-bar', 'status-bar', 'right-dock', 'bottom-drawer']);
    expect(approvals.defaultSlots).toEqual(['sidebar.top-bar', 'status-bar']);
    expect(approvals.configSchema?.map((f) => f.key)).toEqual(['showShowQuestions', 'autoJumpOnResolve']);
    expect((await loadValidatedManifest('git-worktree-pulse')).configSchema?.map((f) => f.key)).toEqual(['maxFiles']);
    expect(hasModRenderer('approvals-triage')).toBe(true);
    expect(hasModRenderer('swarm-mini-tree')).toBe(true);
    expect(hasModRenderer('local-ports-watcher')).toBe(true);
  });

  it('builds v2 mods-catalog.json preserving allowedSlots, defaultSlots, and dataSlices without touching repo dist', async () => {
    const { fs, os, path } = await loadNodeModules();
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-v2-catalog-'));
    try {
      const builderSpecifier = ['..', '..', '..', '..', 'scripts', 'templates', 'build-template-catalog.mjs'].join('/');
      const { buildTemplateCatalog } = (await import(/* @vite-ignore */ builderSpecifier)) as {
        buildTemplateCatalog: (opts: { outDir: string }) => {
          modsCatalogPath: string;
          mods: Array<{
            id: string;
            allowedSlots?: string[];
            defaultSlots?: string[];
            dataSlices?: string[];
          }>;
        };
      };
      const result = buildTemplateCatalog({ outDir: tmpOut });
      const byId = new Map(result.mods.map((m) => [m.id, m]));
      for (const id of NEW_V2_MOD_IDS) {
        const entry = byId.get(id);
        expect(entry).toBeDefined();
        expect(entry?.allowedSlots?.length).toBeGreaterThan(0);
        expect(entry?.defaultSlots?.length).toBeGreaterThan(0);
        expect(entry?.dataSlices?.length).toBeGreaterThan(0);
        const rawPack = JSON.parse(fs.readFileSync(path.join(tmpOut, 'mods', `${id}.json`), 'utf8'));
        expect(rawPack.schemaVersion).toBe(2);
      }
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('ApprovalsTriageMod collapses to 0px when empty, enforces explicitUserGesture on approval.resolve, and honors config', async () => {
    const manifest = await loadValidatedManifest('approvals-triage');
    const onAction = vi.fn();

    // Empty state in sidebar.top-bar and status-bar -> 0px null
    const { container, rerender } = render(
      <ApprovalsTriageMod
        manifest={manifest}
        region="sidebar"
        slot="sidebar.top-bar"
        data={BASE_DATA}
        onAction={onAction}
      />
    );
    expect(container.firstChild).toBeNull();

    // Programmatic approval.resolve WITHOUT explicitUserGesture is blocked
    const blocked = dispatchModIntent({
      type: 'approval.resolve',
      approvalId: 'appr-1',
      decision: 'approve',
      threadId: 'thread-a',
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe('requires-user-gesture');

    act(() => {
      batchPublishModHostSlices({
        threads: [{ id: 'thread-a', title: 'Refactor Auth', status: 'needs-you' }],
        asks: [
          {
            id: 'appr-1',
            kind: 'approval',
            title: 'Ejecutar migración SQL',
            summary: 'Requiere confirmación explícita',
            threadId: 'thread-a',
            createdAtMs: Date.now() - 12_000,
          },
          {
            id: 'show-q1',
            kind: 'show-question',
            title: 'Confirmar estrategia de caché',
            threadId: 'thread-a',
            createdAtMs: Date.now() - 5_000,
          },
        ],
      });
    });

    // Alert strip mounts in sidebar.top-bar when asks > 0
    expect(screen.getByTestId('approvals-triage-topbar')).toBeTruthy();

    // Full triage dock view respects showShowQuestions=false and autoJumpOnResolve=true
    rerender(
      <ApprovalsTriageMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        config={{ showShowQuestions: false, autoJumpOnResolve: true }}
        onAction={onAction}
      />
    );
    expect(screen.getByTestId('approvals-item-appr-1')).toBeTruthy();
    expect(screen.queryByTestId('approvals-item-show-q1')).toBeNull();

    fireEvent.click(screen.getByTestId('approvals-approve-appr-1'));
    const resolveEvent = capturedIntents.find((e) => e.intent.type === 'approval.resolve');
    expect(resolveEvent?.explicitUserGesture).toBe(true);
    expect(resolveEvent?.intent).toEqual({
      type: 'approval.resolve',
      approvalId: 'appr-1',
      decision: 'approve',
      threadId: 'thread-a',
    });
    const jumpEvent = capturedIntents.find((e) => e.intent.type === 'thread.focus');
    expect(jumpEvent?.intent).toEqual({ type: 'thread.focus', threadId: 'thread-a' });

    fireEvent.click(screen.getByTestId('approvals-deny-appr-1'));
    const denyEvent = capturedIntents.filter((e) => e.intent.type === 'approval.resolve')[1];
    expect(denyEvent?.explicitUserGesture).toBe(true);
    expect(denyEvent?.intent).toMatchObject({ approvalId: 'appr-1', decision: 'deny' });
  });

  it('SwarmMiniTreeMod groups coordinator -> child workers, rolls up attention badges, and dispatches focus intents', async () => {
    const manifest = await loadValidatedManifest('swarm-mini-tree');
    act(() => {
      batchPublishModHostSlices({
        threads: [{ id: 'th-1', title: 'Fase 3 Mods', status: 'running' }],
        agents: [
          { id: 'coord-1', name: 'Coordinador', model: 'claude-4', status: 'running', tool: 'orchestrate', threadId: 'th-1', elapsedMs: 95_000 },
          { id: 'worker-1', name: 'Worker UI', model: 'gemini-pro', status: 'needs-you', tool: 'vitest', parentId: 'coord-1', threadId: 'th-1', elapsedMs: 42_000 },
        ],
      });
    });

    const { rerender } = render(
      <SwarmMiniTreeMod manifest={manifest} region="sidebar" slot="sidebar.mod-dock" data={BASE_DATA} onAction={vi.fn()} />
    );

    expect(screen.getByTestId('swarm-mini-tree-sidebar')).toBeTruthy();
    expect(screen.getByTestId('swarm-attention-coord-1').textContent).toContain('1 alert');
    expect(screen.getByTestId('swarm-node-worker-1').textContent).toContain('gemini-pro');
    expect(screen.getByTestId('swarm-node-worker-1').textContent).toContain('42s');
    expect(
      screen.getByTestId('swarm-node-coord-1').querySelector('[data-testid="pack-character-avatar"]')
    ).toHaveAttribute('data-pack-archetype', 'alpha');
    expect(
      screen.getByTestId('swarm-node-worker-1').querySelector('[data-testid="pack-character-avatar"]')
    ).toHaveAttribute('data-pack-archetype', 'scout');

    fireEvent.click(screen.getByTestId('swarm-node-worker-1'));
    expect(capturedIntents[0]?.intent).toEqual({ type: 'agent.focus', agentId: 'worker-1', threadId: 'th-1' });
    fireEvent.click(screen.getByTestId('swarm-thread-worker-1'));
    expect(capturedIntents[1]?.intent).toEqual({ type: 'thread.focus', threadId: 'th-1' });

    rerender(
      <SwarmMiniTreeMod manifest={manifest} region="right-dock" slot="right-dock" data={BASE_DATA} onAction={vi.fn()} />
    );
    expect(screen.getByTestId('swarm-mini-tree-dock')).toBeTruthy();
    expect(
      screen.getByTestId('swarm-node-coord-1').querySelector('[data-testid="pack-character-avatar"]')
    ).toHaveAttribute('data-pack-archetype', 'alpha');
    expect(
      screen.getByTestId('swarm-node-worker-1').querySelector('[data-testid="pack-character-avatar"]')
    ).toHaveAttribute('data-pack-archetype', 'scout');
  });

  it('LocalPortsWatcherMod collapses cleanly when empty, opens Kite Browser, and copies URL', async () => {
    const manifest = await loadValidatedManifest('local-ports-watcher');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { container, rerender } = render(
      <LocalPortsWatcherMod
        manifest={manifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        workspaceId="ws-1"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();

    act(() => {
      batchPublishModHostSlices({
        ports: [
          { port: 5173, host: 'localhost', url: 'http://localhost:5173', label: 'Vite Dev', workspaceId: 'ws-1', source: 'terminal' },
          { port: 8080, host: 'localhost', url: 'http://localhost:8080', label: 'Otro WS', workspaceId: 'ws-other', source: 'sidecar' },
        ],
      });
    });

    rerender(
      <LocalPortsWatcherMod
        manifest={manifest} region="right-dock" slot="right-dock" workspaceId="ws-1"
        config={{ workspaceOnly: true }} data={BASE_DATA} onAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('local-port-row-5173')).toBeTruthy();
    expect(screen.queryByTestId('local-port-row-8080')).toBeNull();
    fireEvent.click(screen.getByTestId('local-port-open-5173'));
    expect(capturedIntents[0]?.intent).toEqual({ type: 'url.openBrowser', url: 'http://localhost:5173' });
    fireEvent.click(screen.getByTestId('local-port-copy-5173'));
    expect(writeText).toHaveBeenCalledWith('http://localhost:5173');
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  it('switches ApprovalsTriageMod, SwarmMiniTreeMod, and LocalPortsWatcherMod copy live between en and es', async () => {
    const [approvalsManifest, swarmManifest, portsManifest] = await Promise.all([
      loadValidatedManifest('approvals-triage'),
      loadValidatedManifest('swarm-mini-tree'),
      loadValidatedManifest('local-ports-watcher'),
    ]);

    act(() => {
      batchPublishModHostSlices({
        asks: [
          {
            id: 'appr-live',
            kind: 'approval',
            title: 'Deploy check',
            threadId: 'th-live',
            createdAtMs: Date.now() - 3_000,
          },
        ],
        agents: [
          { id: 'coord-live', name: 'Lead', status: 'running', tool: 'orchestrate' },
          { id: 'child-live', name: 'Worker', status: 'needs-you', parentId: 'coord-live' },
        ],
        ports: [
          { port: 3000, host: 'localhost', url: 'http://localhost:3000', label: 'Web', source: 'probe' },
        ],
      });
    });

    render(
      <div>
        <ApprovalsTriageMod manifest={approvalsManifest} region="right-dock" slot="right-dock" data={BASE_DATA} onAction={vi.fn()} />
        <SwarmMiniTreeMod manifest={swarmManifest} region="right-dock" slot="right-dock" data={BASE_DATA} onAction={vi.fn()} />
        <LocalPortsWatcherMod manifest={portsManifest} region="right-dock" slot="right-dock" data={BASE_DATA} onAction={vi.fn()} />
      </div>
    );

    expect(screen.getByText('Approvals Triage')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByText('Swarm Mini Tree')).toBeInTheDocument();
    expect(screen.getByText('1 alert')).toBeInTheDocument();
    expect(screen.getByText('Local Ports')).toBeInTheDocument();
    expect(screen.getByText('Detected')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Cola de Aprobaciones')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeInTheDocument();
    expect(screen.getByText('Árbol de Subagentes')).toBeInTheDocument();
    expect(screen.getByText('1 alerta')).toBeInTheDocument();
    expect(screen.getByText('Monitor de Puertos Locales')).toBeInTheDocument();
    expect(screen.getByText('Detectado')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByText('Approvals Triage')).toBeInTheDocument();
  });

  it('renders declarative v2 mods (git-worktree-pulse, quality-gate-pulse, context-cost-meter) with live slices and intents', async () => {
    const [gitManifest, gateManifest, costManifest] = await Promise.all([
      loadValidatedManifest('git-worktree-pulse'),
      loadValidatedManifest('quality-gate-pulse'),
      loadValidatedManifest('context-cost-meter'),
    ]);
    act(() => {
      batchPublishModHostSlices({
        git: {
          workspaceId: 'ws-1',
          workspaceName: 'kite',
          branch: 'feat/v2',
          ahead: 2,
          behind: 0,
          changedCount: 2,
          modifiedFiles: [
            { path: 'src/App.tsx', status: 'modified', insertions: 14, deletions: 3 },
          ],
          worktrees: [{ path: '/repo', branch: 'feat/v2', isMain: true }],
        },
        tasks: {
          pendingCount: 2,
          inProgressCount: 1,
          completedCount: 5,
          totalCount: 8,
          items: [],
        },
        quotas: {
          lowestRemainingPct: 12,
          summaryPct: 12,
          statusTone: 'danger',
          activeLabel: 'Claude 12%',
          providers: [{ provider: 'claude', label: 'Claude', remainingPct: 12, tone: 'danger' }],
          updatedAtMs: Date.now(),
        },
        threads: [
          { id: 't1', title: 'Main', status: 'running', isActive: true, contextPct: 88 },
          { id: 't2', title: 'Worker', status: 'idle', contextPct: 45 },
        ],
      });
    });

    const onAction = vi.fn();
    const { rerender } = render(
      <DeclarativeModRenderer
        manifest={gitManifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        onAction={onAction}
      />
    );
    expect(screen.getByText('feat/v2')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mod-list-item-git-top-files-0'));
    expect(capturedIntents.some((e) => e.intent.type === 'panel.open' && e.intent.panelId === 'diffs')).toBe(true);

    rerender(
      <DeclarativeModRenderer
        manifest={gateManifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        onAction={onAction}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reejecutar gate' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar fallo al thread' }));
    expect(capturedIntents.some((e) => e.intent.type === 'command.run' && e.intent.commandId === 'verify.gate')).toBe(true);
    expect(capturedIntents.some((e) => e.intent.type === 'prompt.insert')).toBe(true);

    rerender(
      <DeclarativeModRenderer
        manifest={costManifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        onAction={onAction}
      />
    );
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Tendencia de contexto' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '/compact' }));
    expect(capturedIntents.some((e) => e.intent.type === 'prompt.insert' && e.intent.text === '/compact')).toBe(true);
  });
});
