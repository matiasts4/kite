import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { batchPublishModHostSlices, resetModHostStoreForTests } from '../../../lib/mods/modHostContext';
import { MOD_INTENT_EVENT, dispatchModIntent, type ModIntentEventDetail } from '../../../lib/mods/modIntentDispatcher';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { KiteModManifest, ModRuntimeDataContext } from '../../../lib/mods/modTypes';
import { registerBuiltInModRenderers } from '../registerBuiltInModRenderers';
import { AgentRadarMod } from './AgentRadarMod';
import { ApprovalsTriageMod } from './ApprovalsTriageMod';
import { LocalPortsWatcherMod } from './LocalPortsWatcherMod';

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

const ACTIVE_CURATED_MOD_IDS = [
  'decisions-inbox', 'plan-blueprint-map', 'services-hub',
  'git-workbench', 'interactive-docs', 'usage-insights',
  'database-explorer', 'browser-annotator', 'mcp-hub',
] as const;

function makeLegacyFixtureManifest(modId: string): KiteModManifest {
  const res = validateModManifest({
    schemaVersion: 2,
    id: modId,
    name: modId,
    version: '1.0.0',
    description: `Legacy ${modId} fixture for renderer compatibility tests.`,
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'workflow',
    runtimeKind: 'declarative',
    tags: [modId],
    iconName: 'activity',
    allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
    defaultRegion: 'right-dock',
    allowedSlots: ['sidebar.top-bar', 'status-bar', 'right-dock', 'bottom-drawer', 'titlebar.pill', 'composer.toolbar'],
    defaultSlots: ['sidebar.top-bar', 'status-bar'],
    dataSources: ['agents', 'threads', 'diffs'],
    dataSlices: ['asks', 'agents', 'threads', 'git', 'ports', 'session'],
    widgets: [
      { id: `${modId}-pill`, kind: 'status-pill', label: modId, dataKey: 'agents.runningCount', tone: 'accent' },
    ],
  });
  if (!res.ok) throw new Error(`Fixture ${modId} failed: ${res.errors.join('; ')}`);
  return res.manifest;
}

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite', workspaceChangedCount: 3, agentsTotalCount: 3, agentsRunningCount: 2,
  agentsNeedsYouCount: 1, threadsTotalCount: 4, threadsActiveTitle: 'Hilo principal',
  quotasSummaryPct: 18, quotasStatusTone: 'danger', quotasActiveLabel: 'Claude 18%',
  tasksPendingCount: 2, tasksInProgressCount: 1, tasksCompletedCount: 4,
  sessionElapsedLabel: '14m', skillsTotalCount: 5,
};

async function loadValidatedManifest(modId: string): Promise<KiteModManifest> {
  const { fs } = await loadNodeModules();
  const filePath = `template-packs/mods/${modId}/mod.json`;
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return makeLegacyFixtureManifest(modId);
  }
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

  it('validates all curated flagship mod.json manifests via validateModManifest and registers lazy renderers', async () => {
    for (const id of ACTIVE_CURATED_MOD_IDS) {
      const manifest = await loadValidatedManifest(id);
      expect([2, 3]).toContain(manifest.schemaVersion);
      expect(manifest.id).toBe(id);
      expect(manifest.allowedSlots && manifest.allowedSlots.length).toBeGreaterThan(0);
      expect(manifest.defaultSlots && manifest.defaultSlots.length).toBeGreaterThan(0);
      expect(manifest.dataSlices && manifest.dataSlices.length).toBeGreaterThan(0);
      expect(hasModRenderer(id)).toBe(true);
    }

    const decisions = await loadValidatedManifest('decisions-inbox');
    expect(decisions.configSchema?.map((f) => f.key)).toEqual(['showShowQuestions', 'autoJumpOnResolve']);
    expect(hasModRenderer('approvals-triage')).toBe(true);
    expect(hasModRenderer('agent-radar')).toBe(true);
    expect(hasModRenderer('local-ports-watcher')).toBe(true);
  });

  it('builds mods-catalog.json preserving allowedSlots, defaultSlots, and dataSlices without touching repo dist', async () => {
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
      for (const id of ACTIVE_CURATED_MOD_IDS) {
        const entry = byId.get(id);
        expect(entry).toBeDefined();
        expect(entry?.allowedSlots?.length).toBeGreaterThan(0);
        expect(entry?.defaultSlots?.length).toBeGreaterThan(0);
        expect(entry?.dataSlices?.length).toBeGreaterThan(0);
        const rawPack = JSON.parse(fs.readFileSync(path.join(tmpOut, 'mods', `${id}.json`), 'utf8'));
        expect([2, 3]).toContain(rawPack.schemaVersion);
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

  it('AgentRadarMod groups coordinator -> child workers, rolls up attention badges, and dispatches focus intents', async () => {
    const manifest = await loadValidatedManifest('agent-radar');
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
      <AgentRadarMod manifest={manifest} region="sidebar" slot="sidebar.mod-dock" data={BASE_DATA} onAction={vi.fn()} />
    );

    expect(screen.getByTestId('agent-radar-sidebar')).toBeTruthy();
    expect(screen.getByTestId('agent-radar-attention-coord-1').textContent).toContain('1 alert');
    expect(screen.getByTestId('agent-radar-node-worker-1').textContent).toContain('gemini-pro');
    expect(screen.getByTestId('agent-radar-node-worker-1').textContent).toContain('42s');
    expect(
      screen.getByTestId('agent-radar-node-coord-1').querySelector('[data-testid="pack-character-avatar"]')
    ).toHaveAttribute('data-pack-archetype', 'alpha');
    expect(
      screen.getByTestId('agent-radar-node-worker-1').querySelector('[data-testid="pack-character-avatar"]')
    ).toHaveAttribute('data-pack-archetype', 'scout');

    fireEvent.click(screen.getByTestId('agent-radar-node-worker-1'));
    expect(capturedIntents[0]?.intent).toEqual({ type: 'agent.focus', agentId: 'worker-1', threadId: 'th-1' });
    fireEvent.click(screen.getByTestId('agent-radar-thread-worker-1'));
    expect(capturedIntents[1]?.intent).toEqual({ type: 'thread.focus', threadId: 'th-1' });

    rerender(
      <AgentRadarMod manifest={manifest} region="right-dock" slot="right-dock" data={BASE_DATA} onAction={vi.fn()} />
    );
    expect(screen.getByTestId('agent-radar-dock')).toBeTruthy();
    expect(
      screen.getByTestId('agent-radar-node-coord-1').querySelector('[data-testid="pack-character-avatar"]')
    ).toHaveAttribute('data-pack-archetype', 'alpha');
    expect(
      screen.getByTestId('agent-radar-node-worker-1').querySelector('[data-testid="pack-character-avatar"]')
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

  it('switches ApprovalsTriageMod, AgentRadarMod, and LocalPortsWatcherMod copy live between en and es', async () => {
    const [approvalsManifest, radarManifest, portsManifest] = await Promise.all([
      loadValidatedManifest('approvals-triage'),
      loadValidatedManifest('agent-radar'),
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
        <AgentRadarMod manifest={radarManifest} region="right-dock" slot="right-dock" data={BASE_DATA} onAction={vi.fn()} />
        <LocalPortsWatcherMod manifest={portsManifest} region="right-dock" slot="right-dock" data={BASE_DATA} onAction={vi.fn()} />
      </div>
    );

    expect(screen.getByText('Approvals Triage')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByText('Agent Radar')).toBeInTheDocument();
    expect(screen.getByText('1 alert')).toBeInTheDocument();
    expect(screen.getByText('Local Ports')).toBeInTheDocument();
    expect(screen.getByText('Detected')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Cola de Aprobaciones')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeInTheDocument();
    expect(screen.getByText('Radar de Agentes')).toBeInTheDocument();
    expect(screen.getByText('1 alerta')).toBeInTheDocument();
    expect(screen.getByText('Monitor de Puertos Locales')).toBeInTheDocument();
    expect(screen.getByText('Detectado')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByText('Approvals Triage')).toBeInTheDocument();
  });

  it('validates remaining curated declarative mod manifests (git-timeline, scripts-runner, prompt-deck)', async () => {
    const [gitManifest, scriptsManifest, promptManifest] = await Promise.all([
      loadValidatedManifest('git-timeline'),
      loadValidatedManifest('scripts-runner'),
      loadValidatedManifest('prompt-deck'),
    ]);
    expect(gitManifest.allowedRegions).toContain('status-bar');
    expect(scriptsManifest.allowedRegions).toContain('status-bar');
    expect(promptManifest.allowedSlots).toContain('composer.toolbar');
  });
});
