import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import kiteVerseManifestJson from '../../../../template-packs/mods/kite-verse/mod.json';
import {
  getShared,
  resetExtensionSharedBusForTests,
  setShared,
} from '../../../lib/extensions/extensionSharedBus';
import {
  batchPublishModHostSlices,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import {
  MOD_FOCUS_AGENT_EVENT,
  MOD_FOCUS_THREAD_EVENT,
} from '../../../lib/mods/modIntentDispatcher';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { ModAgentItem, ModAskItem, ModThreadItem } from '../../../lib/mods/modTypes';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
import { KiteVerseAmbientStrip } from './KiteVerseAmbientStrip';
import { KiteVerseMod } from './KiteVerseMod';
import {
  AMBIENT_STRIP_BUS_KEY,
  ESCALATION_ORDER,
  ESCALATION_PRIORITY,
  SNOOZE_THRESHOLD_MS,
  buildKiteVerseStudioModel,
  compareEscalationState,
  mapAgentToEscalationState,
  mapAskToEscalationState,
  solveAmbientNameplateLayout,
} from './kiteVerseStudioModel';

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 3,
  agentsTotalCount: 4,
  agentsRunningCount: 2,
  agentsNeedsYouCount: 1,
  threadsTotalCount: 5,
  threadsActiveTitle: 'KiteVerse Studio v3',
  quotasSummaryPct: 68,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 68%',
  tasksPendingCount: 1,
  tasksInProgressCount: 2,
  tasksCompletedCount: 4,
  sessionElapsedLabel: '18m',
  skillsTotalCount: 6,
};

describe('KiteVerse Studio v3 (S4)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetModHostStoreForTests();
    resetExtensionSharedBusForTests();
  });

  afterEach(() => {
    resetModHostStoreForTests();
    resetExtensionSharedBusForTests();
  });

  it('validates template-packs/mods/kite-verse/mod.json as a v3 manifest with overlay and paletteCommands', () => {
    const result = validateModManifest(kiteVerseManifestJson);
    expect(result.ok, result.ok ? '' : result.errors.join('; ')).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.schemaVersion).toBe(3);
    expect(result.manifest.version).toBe('3.1.0');
    expect(result.manifest.overlay).toEqual({
      kind: 'dialog',
      widthPx: 980,
      heightPx: 620,
      anchor: 'center',
      closeOnBackdrop: true,
    });
    expect(result.manifest.paletteCommands?.map((c) => c.id)).toEqual([
      'kite-verse-open',
      'kite-verse-toggle-strip',
    ]);
    expect(result.manifest.allowedSlots).toEqual([
      'right-dock',
      'bottom-drawer',
      'sidebar.mod-dock',
      'status-bar',
    ]);
    expect(kiteVerseManifestJson.dataSlices).toEqual([
      'agents',
      'asks',
      'threads',
      'mcp',
      'session',
    ]);
    expect(result.manifest.dataSlices).toEqual(
      expect.arrayContaining(['agents', 'asks', 'threads', 'mcp', 'session'])
    );
  });

  it('enforces 7-slot escalation priority ordering (urge > blocked > waiting > working > done > idle > snooze)', () => {
    const shuffled = ['snooze', 'working', 'urge', 'idle', 'done', 'waiting', 'blocked'] as const;
    const sorted = [...shuffled].sort(compareEscalationState);
    expect(sorted).toEqual([...ESCALATION_ORDER]);

    expect(
      mapAgentToEscalationState({ id: 'a1', name: 'Err', status: 'error' })
    ).toBe('urge');
    expect(
      mapAgentToEscalationState({ id: 'a2', name: 'Block', status: 'needs-you' })
    ).toBe('blocked');
    expect(
      mapAskToEscalationState({
        id: 'ask-q',
        kind: 'show-question',
        title: 'Pick color',
        threadId: 't1',
        createdAtMs: 1,
      })
    ).toBe('waiting');
    expect(
      mapAgentToEscalationState({ id: 'a3', name: 'Work', status: 'running' })
    ).toBe('working');
    expect(
      mapAgentToEscalationState({ id: 'a4', name: 'Done', status: 'completed' })
    ).toBe('done');
    expect(
      mapAgentToEscalationState({ id: 'a5', name: 'Idle', status: 'idle', elapsedMs: 1000 })
    ).toBe('idle');
    expect(
      mapAgentToEscalationState({
        id: 'a6',
        name: 'Sleep',
        status: 'idle',
        elapsedMs: SNOOZE_THRESHOLD_MS + 5000,
      })
    ).toBe('snooze');
  });

  it('groups Coordinator desks with Subagent intern stools, flags graduating interns, and applies 14% search dimming', () => {
    const agents: ModAgentItem[] = [
      {
        id: 'coord-alpha',
        name: 'Alpha Lead',
        status: 'running',
        tool: 'edit_file KiteVerseMod.tsx',
        model: 'claude-sonnet',
        threadId: 't-alpha',
        workspaceId: 'ws-kite',
      },
      {
        id: 'sub-frontend',
        name: 'UI Intern',
        status: 'completed',
        parentId: 'coord-alpha',
        tool: 'css-audit',
        threadId: 't-alpha',
      },
      {
        id: 'coord-beta',
        name: 'Beta Ops',
        status: 'idle',
        elapsedMs: SNOOZE_THRESHOLD_MS + 10_000,
        threadId: 't-beta',
      },
    ];
    const threads: ModThreadItem[] = [
      { id: 't-alpha', title: 'Studio Canvas Rebuild', status: 'running' },
      { id: 't-beta', title: 'Nightly Maintenance', status: 'idle' },
    ];
    const asks: ModAskItem[] = [];

    const unfiltered = buildKiteVerseStudioModel({ agents, threads, asks });
    expect(unfiltered.desks).toHaveLength(2);
    expect(unfiltered.desks[0].id).toBe('coord-alpha');
    expect(unfiltered.desks[0].activeFile).toBe('KiteVerseMod.tsx');
    expect(unfiltered.desks[0].interns).toHaveLength(1);
    expect(unfiltered.desks[0].interns[0].graduating).toBe(true);
    expect(unfiltered.desks[0].interns[0].role).toBe('Frontend');
    expect(unfiltered.desks[1].state).toBe('snooze');
    expect(unfiltered.stateCounts.working).toBe(1);
    expect(unfiltered.stateCounts.done).toBe(1);
    expect(unfiltered.stateCounts.snooze).toBe(1);

    // Search dimming: query matches "KiteVerseMod" -> Alpha stays bright, Beta dims
    const filtered = buildKiteVerseStudioModel({
      agents,
      threads,
      asks,
      searchQuery: 'KiteVerseMod',
    });
    expect(filtered.isFiltered).toBe(true);
    expect(filtered.desks[0].dimmed).toBe(false);
    expect(filtered.desks[1].dimmed).toBe(true);
  });

  it('solves collision-free 1D ambient nameplates keeping higher-priority states visible', () => {
    const solved = solveAmbientNameplateLayout(
      [
        {
          id: 'idle-1',
          name: 'Idle Bot',
          state: 'idle',
          priority: ESCALATION_PRIORITY.idle,
          isCoordinator: false,
          graduating: false,
          threadId: 't1',
          speechBubble: null,
          dimmed: false,
          xPct: 50,
        },
        {
          id: 'urge-1',
          name: 'Urgent Lead',
          state: 'urge',
          priority: ESCALATION_PRIORITY.urge,
          isCoordinator: true,
          graduating: false,
          threadId: 't2',
          speechBubble: 'Approval!',
          dimmed: false,
          xPct: 52,
        },
        {
          id: 'work-1',
          name: 'Far Worker',
          state: 'working',
          priority: ESCALATION_PRIORITY.working,
          isCoordinator: true,
          graduating: false,
          threadId: 't3',
          speechBubble: null,
          dimmed: false,
          xPct: 86,
        },
      ],
      { minGapPct: 14 }
    );

    const urgent = solved.find((a) => a.id === 'urge-1')!;
    const idle = solved.find((a) => a.id === 'idle-1')!;
    const worker = solved.find((a) => a.id === 'work-1')!;

    expect(urgent.showNameplate).toBe(true);
    expect(idle.showNameplate).toBe(false); // suppressed by collision with higher-priority urgent
    expect(worker.showNameplate).toBe(true); // far enough away -> no collision
  });

  it('renders living studio desks, intern graduation badge, search dimming, server rack, and ambient strip toggle synced via extensionSharedBus', () => {
    batchPublishModHostSlices({
      agents: [
        {
          id: 'coord-1',
          name: 'Orion',
          status: 'running',
          tool: 'edit_file App.tsx',
          threadId: 'thread-orion',
        },
        {
          id: 'intern-1',
          name: 'Pixel Scout',
          status: 'completed',
          parentId: 'coord-1',
          tool: 'search',
          threadId: 'thread-orion',
        },
        {
          id: 'coord-2',
          name: 'Atlas',
          status: 'idle',
          threadId: 'thread-atlas',
        },
      ],
      asks: [
        {
          id: 'ask-1',
          kind: 'approval',
          title: 'Deploy release',
          agentId: 'coord-2',
          threadId: 'thread-atlas',
          createdAtMs: 1000,
        },
      ],
      mcp: {
        servers: [],
        totalCount: 3,
        readyCount: 2,
        needsConfigCount: 1,
        errorCount: 0,
        updatedAtMs: 1000,
      },
    });

    render(<KiteVerseMod region="right-dock" data={BASE_DATA} onAction={vi.fn()} />);

    expect(screen.getByText('KiteVerse Studio')).toBeTruthy();
    expect(screen.getByTestId('kv-ambient-strip-toggle').textContent).toContain('Ambient strip');
    expect(screen.getByTestId('kv-server-rack').textContent).toContain('MCP 2/3');
    expect(screen.getByTestId('kv-desk-coord-1')).toBeTruthy();
    expect(screen.getByTestId('kv-intern-intern-1').getAttribute('data-graduating')).toBe('true');
    expect(screen.getByTestId('kv-grad-badge-intern-1')).toBeTruthy();

    // Search dimming dims non-matching desks
    const searchInput = screen.getByTestId('kv-studio-search');
    fireEvent.change(searchInput, { target: { value: 'Orion' } });
    expect(screen.getByTestId('kv-desk-coord-1').getAttribute('data-dimmed')).toBe('false');
    expect(screen.getByTestId('kv-desk-coord-2').getAttribute('data-dimmed')).toBe('true');
    expect(screen.getByTestId('kv-desk-coord-2').className).toContain('kv-seat--dimmed');

    // Toggle 72px ambient strip via shared bus
    expect(screen.queryByTestId('kv-ambient-strip')).toBeNull();
    fireEvent.click(screen.getByTestId('kv-ambient-strip-toggle'));
    expect(getShared<boolean>(AMBIENT_STRIP_BUS_KEY)).toBe(true);
    expect(screen.getByTestId('kv-ambient-strip')).toBeTruthy();
  });

  it('renders KiteVerseAmbientStrip with speech bubbles, click-to-focus, and close synced to shared bus', () => {
    const agentEvents: Array<{ agentId?: string; threadId?: string }> = [];
    const threadEvents: Array<{ threadId?: string }> = [];
    const onAgent = (ev: Event) => agentEvents.push((ev as CustomEvent).detail ?? {});
    const onThread = (ev: Event) => threadEvents.push((ev as CustomEvent).detail ?? {});
    window.addEventListener(MOD_FOCUS_AGENT_EVENT, onAgent);
    window.addEventListener(MOD_FOCUS_THREAD_EVENT, onThread);

    try {
      setShared(AMBIENT_STRIP_BUS_KEY, true);
      batchPublishModHostSlices({
        agents: [
          {
            id: 'ag-1',
            name: 'Sentinel',
            status: 'error',
            threadId: 'th-1',
          },
        ],
        asks: [
          {
            id: 'ask-99',
            kind: 'approval',
            title: 'Confirm push',
            threadId: 'th-2',
            createdAtMs: 5000,
          },
        ],
      });

      render(<KiteVerseAmbientStrip />);

      expect(screen.getByTestId('kv-ambient-strip')).toBeTruthy();
      expect(screen.getByTestId('kv-ambient-bubble-ag-1')).toBeTruthy();
      expect(screen.getByTestId('kv-ambient-bubble-ask-ask-99').textContent).toBe('Confirm push');

      fireEvent.click(screen.getByTestId('kv-ambient-actor-ag-1'));
      expect(agentEvents).toEqual([
        expect.objectContaining({ agentId: 'ag-1', threadId: 'th-1' }),
      ]);

      fireEvent.click(screen.getByTestId('kv-ambient-actor-ask-ask-99'));
      expect(threadEvents).toEqual([expect.objectContaining({ threadId: 'th-2' })]);

      fireEvent.click(screen.getByTestId('kv-ambient-strip-close'));
      expect(getShared<boolean>(AMBIENT_STRIP_BUS_KEY)).toBe(false);
    } finally {
      window.removeEventListener(MOD_FOCUS_AGENT_EVENT, onAgent);
      window.removeEventListener(MOD_FOCUS_THREAD_EVENT, onThread);
    }
  });
});
