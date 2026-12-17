import { beforeEach, describe, expect, it } from 'vitest';
import decisionsInboxManifest from '../../../../template-packs/mods/decisions-inbox/mod.json';
import {
  getShared,
  resetExtensionSharedBusForTests,
} from '../../../lib/extensions/extensionSharedBus';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { ModAskItem } from '../../../lib/mods/modTypes';
import {
  DECISIONS_INBOX_COUNTS_BUS_KEY,
  DECISIONS_INBOX_STORAGE_KEY,
  addLocalFinding,
  computeInboxCounts,
  dismissFinding,
  enrichAskItem,
  getDecisionsInboxState,
  hydrateFindings,
  hydratePrSummary,
  isSnoozed,
  markFindingConverted,
  pruneExpiredSnoozes,
  publishInboxCounts,
  resetDecisionsInboxStoreForTests,
  restoreFinding,
  snoozeItem,
  wakeItem,
  type DecisionsInboxCounts,
} from './decisionsInboxStore';

describe('decisionsInboxStore', () => {
  beforeEach(() => {
    resetDecisionsInboxStoreForTests();
    resetExtensionSharedBusForTests();
  });

  it('enriches approval, show-question, and error asks with recommendation, rationale, and 1..9 options', () => {
    const approval: ModAskItem = {
      id: 'ask-1',
      kind: 'approval',
      title: 'Run database migration',
      summary: 'Applies 0042_add_index.sql safely.\nRecommendation: Approve\nRationale: Zero-downtime concurrent index.',
      threadId: 'thread-1',
      createdAtMs: 1_000,
    };
    const enrichedApproval = enrichAskItem(approval, {}, 2_000);
    expect(enrichedApproval.recommendation).toBe('Approve');
    expect(enrichedApproval.rationale).toBe('Zero-downtime concurrent index.');
    expect(enrichedApproval.options).toHaveLength(2);
    expect(enrichedApproval.options[0]).toMatchObject({ index: 1, label: 'Approve', decision: 'approve' });
    expect(enrichedApproval.options[1]).toMatchObject({ index: 2, label: 'Deny', decision: 'deny' });

    const question: ModAskItem = {
      id: 'ask-2',
      kind: 'show-question',
      title: 'Choose cache strategy',
      summary:
        'Rationale: Memory budget is 64 MiB.\n1. LRU in-memory (Recommended)\n2. Disk-backed SQLite\n3. No cache',
      threadId: 'thread-2',
      createdAtMs: 1_500,
    };
    const enrichedQuestion = enrichAskItem(question, {}, 2_000);
    expect(enrichedQuestion.options).toHaveLength(3);
    expect(enrichedQuestion.options[0]).toMatchObject({
      index: 1,
      label: 'LRU in-memory',
      recommended: true,
    });
    expect(enrichedQuestion.recommendation).toBe('LRU in-memory');
    expect(enrichedQuestion.rationale).toBe('Memory budget is 64 MiB.');
  });

  it('persists snooze state to localStorage and supports wake and expiration pruning', () => {
    const baseNow = 100_000;
    snoozeItem('ask-1', 15, baseNow);
    expect(isSnoozed('ask-1', baseNow + 60_000)).toBe(true);
    expect(isSnoozed('ask-1', baseNow + 16 * 60_000)).toBe(false);

    const raw = localStorage.getItem(DECISIONS_INBOX_STORAGE_KEY);
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!).snoozedUntilById['ask-1']).toBe(baseNow + 15 * 60_000);

    pruneExpiredSnoozes(baseNow + 16 * 60_000);
    expect(getDecisionsInboxState().snoozedUntilById['ask-1']).toBeUndefined();

    snoozeItem('ask-2', 30, baseNow);
    expect(isSnoozed('ask-2', baseNow + 1_000)).toBe(true);
    wakeItem('ask-2');
    expect(isSnoozed('ask-2', baseNow + 1_000)).toBe(false);
  });

  it('hydrates and merges bus + local findings with severity sorting, dismiss, restore, and convert', () => {
    const local = addLocalFinding({
      severity: 'low',
      summary: 'Extract duplicate formatter helper',
      filePath: 'src/lib/format.ts',
      line: 42,
      nowMs: 5_000,
    });
    expect(local).not.toBeNull();

    const busFindings = [
      {
        id: 'bus-high-1',
        severity: 'high',
        summary: 'Unhandled null ref in IPC parser',
        filePath: 'src/lib/ipc.ts',
        createdAtMs: 4_000,
      },
      {
        id: 'bus-med-1',
        severity: 'medium',
        summary: 'Missing retry backoff on reconnect',
        createdAtMs: 4_500,
      },
    ];

    let merged = hydrateFindings(busFindings, getDecisionsInboxState());
    expect(merged.map((f) => f.id)).toEqual(['bus-high-1', 'bus-med-1', local!.id]);

    markFindingConverted('bus-high-1');
    dismissFinding('bus-med-1');
    merged = hydrateFindings(busFindings, getDecisionsInboxState());
    expect(merged.find((f) => f.id === 'bus-high-1')?.convertedToPrompt).toBe(true);
    expect(merged.find((f) => f.id === 'bus-med-1')?.dismissed).toBe(true);

    restoreFinding('bus-med-1');
    merged = hydrateFindings(busFindings, getDecisionsInboxState());
    expect(merged.find((f) => f.id === 'bus-med-1')?.dismissed).toBe(false);
  });

  it('hydrates PR summaries and publishes counts to extensionSharedBus', () => {
    const prs = hydratePrSummary({
      prs: [
        {
          number: 128,
          title: 'Add Studio Instrument Primitives',
          branch: 'feat/studio-kit',
          unresolvedComments: 3,
          failingChecks: 1,
        },
      ],
    });
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({
      id: 'pr-128',
      number: 128,
      status: 'failing-checks',
      unresolvedComments: 3,
      failingChecks: 1,
    });

    const ask = enrichAskItem(
      { id: 'a1', kind: 'approval', title: 'Approve', threadId: 't1', createdAtMs: 1_000 },
      {},
      2_000
    );
    const finding = addLocalFinding({ severity: 'high', summary: 'Critical race' })!;
    const counts = computeInboxCounts([ask], [finding], prs);
    expect(counts).toEqual({
      unsnoozedAsks: 1,
      snoozedAsks: 0,
      activeFindings: 1,
      highFindings: 1,
      awaitingPrs: 1,
      urgentTotal: 2,
    });

    publishInboxCounts(counts);
    expect(getShared<DecisionsInboxCounts>(DECISIONS_INBOX_COUNTS_BUS_KEY)).toEqual(counts);
  });

  it('validates template-packs/mods/decisions-inbox/mod.json as schemaVersion 3', () => {
    const res = validateModManifest(decisionsInboxManifest);
    expect(res.ok, res.ok ? '' : res.errors.join('; ')).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.schemaVersion).toBe(3);
    expect(res.manifest.id).toBe('decisions-inbox');
    expect(res.manifest.overlay).toMatchObject({
      kind: 'popup',
      widthPx: 520,
      heightPx: 580,
      anchor: 'right',
    });
    expect(res.manifest.paletteCommands?.[0]?.id).toBe('decisions-inbox-open');
    expect(res.manifest.allowedSlots).toEqual([
      'right-dock',
      'sidebar.top-bar',
      'titlebar.pill',
      'bottom-drawer',
      'status-bar',
    ]);
    expect(res.manifest.defaultSlots).toEqual(['right-dock', 'sidebar.top-bar']);
    expect(res.manifest.dataSlices).toHaveLength(4);
    expect(res.manifest.dataSlices).toEqual(
      expect.arrayContaining(['asks', 'agents', 'threads', 'git'])
    );
  });
});
