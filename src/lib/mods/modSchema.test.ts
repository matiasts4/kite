import { describe, expect, it } from 'vitest';
import {
  KITE_MOD_JSON_SCHEMA,
  KITE_MOD_JSON_SCHEMA_V2,
  MAX_MOD_ITEM_LIST_ITEMS,
  MAX_MOD_MANIFEST_BYTES,
  MOD_DATA_SLICE_KEYS,
  MOD_EXTENSION_SLOTS,
  MOD_REGIONS,
  getManifestAllowedSlots,
  getManifestDataSlices,
  normalizeModRegion,
  validateModManifest,
  type KiteModManifest,
} from './modSchema';

function makeValidDeclarativeMod(overrides: Partial<KiteModManifest> = {}): KiteModManifest {
  return {
    schemaVersion: 1,
    id: 'agent-pulse',
    name: 'Agent Activity Monitor',
    version: '1.0.0',
    description: 'Live active runs and waiting alerts in the workspace status bar or dock.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry',
    runtimeKind: 'declarative',
    tags: ['agents', 'telemetry', 'status'],
    iconName: 'activity',
    allowedRegions: ['status-bar', 'right-dock'],
    defaultRegion: 'status-bar',
    dataSources: ['agents', 'subagents'],
    widgets: [
      {
        id: 'running-count',
        kind: 'metric-row',
        label: 'Running Agents',
        dataKey: 'agents.runningCount',
        secondaryDataKey: 'agents.needsYouCount',
        tone: 'accent',
        action: 'panel.open:agents',
        actionLabel: 'Open Agents',
        compactInStatusBar: true,
      },
    ],
    ...overrides,
  };
}

describe('modSchema', () => {
  it('validates a declarative KiteModManifest v1 cleanly', () => {
    const res = validateModManifest(makeValidDeclarativeMod());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.id).toBe('agent-pulse');
    expect(res.manifest.widgets).toHaveLength(1);
    expect(res.manifest.defaultRegion).toBe('status-bar');
  });

  it('validates sandboxed-sidecar and sandboxed-mcp manifests with zero widgets when sandboxRef is valid', () => {
    const sidecar = validateModManifest(
      makeValidDeclarativeMod({
        id: 'sidecar-inspector',
        runtimeKind: 'sandboxed-sidecar',
        widgets: [],
        sandboxRef: {
          sidecarId: 'inspector-sidecar',
          viewPath: 'views/index.html',
        },
      })
    );
    expect(sidecar.ok).toBe(true);

    const mcp = validateModManifest(
      makeValidDeclarativeMod({
        id: 'mcp-viewer',
        runtimeKind: 'sandboxed-mcp',
        widgets: [],
        sandboxRef: {
          mcpServerName: 'kite-ctx',
          mcpToolName: 'kite_ctx',
        },
      })
    );
    expect(mcp.ok).toBe(true);
  });

  it('rejects declarative manifests with 0 widgets or with sandboxRef attached', () => {
    expect(validateModManifest(makeValidDeclarativeMod({ widgets: [] })).ok).toBe(false);
    expect(
      validateModManifest(
        makeValidDeclarativeMod({
          sandboxRef: { sidecarId: 'illegal-on-declarative' },
        })
      ).ok
    ).toBe(false);
  });

  it('rejects reserved id "default", path traversal, prototype keys, and executable fields', () => {
    expect(validateModManifest(makeValidDeclarativeMod({ id: 'default' })).ok).toBe(false);
    expect(validateModManifest(makeValidDeclarativeMod({ id: '../evil' })).ok).toBe(false);

    const withScript = { ...makeValidDeclarativeMod(), script: 'alert(1)' };
    expect(validateModManifest(withScript).ok).toBe(false);

    const withProto = JSON.parse(
      JSON.stringify(makeValidDeclarativeMod()).replace(
        '"id":"agent-pulse"',
        '"id":"agent-pulse","__proto__":{"polluted":true}'
      )
    );
    expect(validateModManifest(withProto).ok).toBe(false);
  });

  it('rejects manifests exceeding 64 KiB cap', () => {
    const mod = makeValidDeclarativeMod();
    const over = validateModManifest(mod, MAX_MOD_MANIFEST_BYTES + 1);
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.errors.some((e) => /64\s*KiB|size/i.test(e))).toBe(true);
    }
  });

  it('rejects non-allowlisted dataKey, action, iconName, duplicate widget IDs, and invalid defaultRegion', () => {
    expect(
      validateModManifest(
        makeValidDeclarativeMod({
          defaultRegion: 'sidebar',
        })
      ).ok
    ).toBe(false);

    expect(
      validateModManifest(
        makeValidDeclarativeMod({
          widgets: [
            {
              id: 'w1',
              kind: 'metric-row',
              label: 'Bad Key',
              dataKey: 'env.secrets' as unknown as KiteModManifest['widgets'][number]['dataKey'],
            },
          ],
        })
      ).ok
    ).toBe(false);

    expect(
      validateModManifest(
        makeValidDeclarativeMod({
          widgets: [
            {
              id: 'w1',
              kind: 'action-bar',
              label: 'Bad Action',
              action: 'shell.exec:rm' as unknown as KiteModManifest['widgets'][number]['action'],
            },
          ],
        })
      ).ok
    ).toBe(false);

    expect(
      validateModManifest(
        makeValidDeclarativeMod({
          widgets: [
            { id: 'dup', kind: 'status-pill', label: 'A' },
            { id: 'dup', kind: 'status-pill', label: 'B' },
          ],
        })
      ).ok
    ).toBe(false);
  });

  it('rejects traversal in sandboxRef.viewPath and missing required sandboxRef fields', () => {
    expect(
      validateModManifest(
        makeValidDeclarativeMod({
          runtimeKind: 'sandboxed-sidecar',
          widgets: [],
          sandboxRef: { sidecarId: 'ok-sidecar', viewPath: '../../etc/passwd' },
        })
      ).ok
    ).toBe(false);

    expect(
      validateModManifest(
        makeValidDeclarativeMod({
          runtimeKind: 'sandboxed-mcp',
          widgets: [],
        })
      ).ok
    ).toBe(false);
  });

  it('exports deterministic KITE_MOD_JSON_SCHEMA v1 contract', () => {
    expect(KITE_MOD_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(KITE_MOD_JSON_SCHEMA.properties.schemaVersion.const).toBe(1);
    expect(KITE_MOD_JSON_SCHEMA.required).toContain('allowedRegions');
  });

  it('tolerates null optional fields from Rust serde Option::None serialization and validates notebook-pen/flame icons', () => {
    const rawRustPayload: Record<string, unknown> = {
      ...makeValidDeclarativeMod({
        id: 'scratchpad',
        iconName: 'notebook-pen',
      }),
      sandboxRef: null,
      widgets: [
        {
          id: 'scratchpad-note',
          kind: 'callout',
          label: 'Scratchpad',
          dataKey: null,
          secondaryDataKey: null,
          tone: 'neutral',
          action: null,
          actionLabel: null,
          compactInStatusBar: null,
        },
      ],
    };
    const res = validateModManifest(rawRustPayload);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.iconName).toBe('notebook-pen');
      expect(res.manifest.sandboxRef).toBeUndefined();
      expect(res.manifest.widgets[0].action).toBeUndefined();
    }
  });

  it('supports v2 extension slots, normalizeModRegion, 10 data slices, kv-grid/sparkline/item-list clamping, showWhen, toneRules, intents, and configSchema', () => {
    expect(MOD_REGIONS).toEqual(['right-dock', 'sidebar', 'status-bar']);
    expect(MOD_EXTENSION_SLOTS).toContain('sidebar.top-bar');
    expect(MOD_EXTENSION_SLOTS).toContain('thread-row.badge');
    expect(MOD_EXTENSION_SLOTS).toContain('composer.toolbar');
    expect(MOD_EXTENSION_SLOTS).toContain('command-palette.commands');
    expect(MOD_EXTENSION_SLOTS).toContain('titlebar.pill');
    expect(MOD_DATA_SLICE_KEYS).toEqual([
      'quotas',
      'oddSpecs',
      'tasks',
      'skills',
      'git',
      'agents',
      'asks',
      'threads',
      'ports',
      'session',
      'mcp',
      'context',
    ]);
    expect(normalizeModRegion('sidebar.top-bar')).toBe('sidebar');
    expect(normalizeModRegion('bottom-drawer')).toBe('right-dock');
    expect(normalizeModRegion('composer.toolbar')).toBe('status-bar');
    expect(normalizeModRegion('titlebar.pill')).toBe('status-bar');

    const v2Payload = {
      schemaVersion: 2,
      id: 'approvals-triage',
      name: 'Approvals Triage',
      version: '2.0.0',
      description: 'Centralized approval queue across all active threads.',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      category: 'workflow',
      runtimeKind: 'declarative',
      tags: ['approvals', 'triage'],
      iconName: 'activity',
      allowedRegions: ['sidebar.top-bar', 'status-bar', 'right-dock', 'bottom-drawer'],
      defaultRegion: 'sidebar.top-bar',
      dataSources: ['asks', 'threads', 'agents'],
      defaultScope: 'workspace',
      configSchema: [
        {
          key: 'onlyUrgent',
          label: 'Only Urgent',
          kind: 'boolean',
          defaultValue: false,
          scope: 'workspace',
        },
        {
          key: 'maxVisible',
          label: 'Max Visible',
          kind: 'number',
          defaultValue: 4,
          min: 1,
          max: 8,
        },
        {
          key: 'density',
          label: 'Density',
          kind: 'enum',
          defaultValue: 'compact',
          options: [
            { value: 'compact', label: 'Compact' },
            { value: 'comfortable', label: 'Comfortable' },
          ],
        },
        {
          key: 'filterTag',
          label: 'Filter Tag',
          kind: 'string',
          defaultValue: '',
          maxLength: 32,
        },
      ],
      widgets: [
        {
          id: 'asks-list',
          kind: 'item-list',
          label: 'Pending Approvals',
          itemsSource: 'asks',
          maxItems: 20, // clamped to <= 8
          itemAction: {
            type: 'thread.focus',
            params: { threadId: '{{threadId}}' },
            label: 'Jump',
          },
          showWhen: { key: 'asks.length', op: 'gt', value: 0 },
          toneRules: [{ when: { key: 'asks.length', op: 'gte', value: 3 }, tone: 'danger' }],
          slots: ['sidebar.top-bar', 'right-dock'],
        },
        {
          id: 'summary-kv',
          kind: 'kv-grid',
          label: 'Queue Stats',
          dataKey: 'agents.needsYouCount',
          intent: { type: 'mod.openDock', modId: 'approvals-triage' },
        },
        {
          id: 'activity-spark',
          kind: 'sparkline',
          label: 'Activity Trend',
          seriesKey: 'quotas.summaryPct',
        },
      ],
    };

    const res = validateModManifest(v2Payload);
    expect(res.ok, res.ok ? '' : res.errors.join('; ')).toBe(true);
    if (!res.ok) return;

    expect(res.manifest.schemaVersion).toBe(2);
    expect(res.manifest.allowedRegions).toEqual(['sidebar', 'status-bar', 'right-dock']);
    expect(res.manifest.defaultRegion).toBe('sidebar');
    expect(getManifestAllowedSlots(res.manifest)).toEqual([
      'sidebar.top-bar',
      'status-bar',
      'right-dock',
      'bottom-drawer',
    ]);
    expect(getManifestDataSlices(res.manifest)).toEqual(['asks', 'threads', 'agents']);
    expect(res.manifest.widgets[0].maxItems).toBe(MAX_MOD_ITEM_LIST_ITEMS);
    expect(res.manifest.widgets[0].itemsSource).toBe('asks');
    expect(res.manifest.configSchema).toHaveLength(4);
    expect(KITE_MOD_JSON_SCHEMA_V2.properties.schemaVersion.enum).toEqual([1, 2, 3]);
  });

  it('rejects invalid v2 showWhen ops, invalid configSchema defaults, and unsafe parameterized intents', () => {
    const badShowWhen = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 2 }),
      widgets: [
        {
          id: 'w1',
          kind: 'callout',
          label: 'Bad Condition',
          showWhen: { key: 'asks.length', op: 'regex' },
        },
      ],
    });
    expect(badShowWhen.ok).toBe(false);

    const badConfig = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 2 }),
      configSchema: [
        {
          key: 'count',
          label: 'Count',
          kind: 'number',
          defaultValue: 99,
          min: 1,
          max: 10,
        },
      ],
    });
    expect(badConfig.ok).toBe(false);

    const badIntentUrl = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 2 }),
      widgets: [
        {
          id: 'w1',
          kind: 'action-bar',
          label: 'Bad URL',
          intent: { type: 'url.openBrowser', url: 'javascript:alert(1)' },
        },
      ],
    });
    expect(badIntentUrl.ok).toBe(false);
  });

  it('is idempotent when re-validating normalized v2 manifests with fine-grained defaultRegion slots', () => {
    const fineGrainedPayloads = [
      {
        ...makeValidDeclarativeMod({ schemaVersion: 2, id: 'approvals-triage' }),
        allowedRegions: ['sidebar.top-bar', 'status-bar', 'right-dock', 'bottom-drawer'],
        defaultRegion: 'sidebar.top-bar',
        allowedSlots: ['sidebar.top-bar', 'status-bar', 'right-dock', 'bottom-drawer'],
        defaultSlots: ['sidebar.top-bar', 'status-bar'],
        dataSlices: ['asks', 'agents', 'threads'],
      },
      {
        ...makeValidDeclarativeMod({ schemaVersion: 2, id: 'context-cost-meter' }),
        allowedRegions: ['thread-row.badge', 'sidebar.footer-slot', 'status-bar'],
        defaultRegion: 'thread-row.badge',
        allowedSlots: ['thread-row.badge', 'sidebar.footer-slot', 'status-bar'],
        defaultSlots: ['thread-row.badge', 'sidebar.footer-slot'],
        dataSlices: ['quotas', 'threads'],
      },
      {
        ...makeValidDeclarativeMod({ schemaVersion: 2, id: 'git-worktree-pulse' }),
        allowedRegions: ['sidebar.mod-dock', 'workspace-row.badge', 'status-bar', 'right-dock'],
        defaultRegion: 'sidebar.mod-dock',
        allowedSlots: ['sidebar.mod-dock', 'workspace-row.badge', 'status-bar', 'right-dock'],
        defaultSlots: ['sidebar.mod-dock', 'status-bar'],
        dataSlices: ['git'],
      },
      {
        ...makeValidDeclarativeMod({ schemaVersion: 2, id: 'drawer-mod' }),
        allowedRegions: ['bottom-drawer', 'status-bar'],
        defaultRegion: 'bottom-drawer',
        allowedSlots: ['bottom-drawer', 'status-bar'],
        defaultSlots: ['bottom-drawer'],
      },
    ];

    for (const raw of fineGrainedPayloads) {
      const first = validateModManifest(raw);
      expect(first.ok, `${raw.id} pass 1: ${first.ok ? '' : first.errors.join('; ')}`).toBe(true);
      if (!first.ok) continue;

      const second = validateModManifest(first.manifest);
      expect(second.ok, `${raw.id} pass 2: ${second.ok ? '' : second.errors.join('; ')}`).toBe(true);
      if (!second.ok) continue;

      expect(second.manifest).toEqual(first.manifest);
    }

    // Still reject coarse defaultRegion not backed by any allowed slot
    const unbackedCoarse = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 2 }),
      allowedRegions: ['status-bar'],
      allowedSlots: ['status-bar'],
      defaultRegion: 'sidebar',
    });
    expect(unbackedCoarse.ok).toBe(false);

    // Still reject fine-grained defaultRegion absent from allowedSlots even when same coarse region exists
    const unbackedFine = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 2 }),
      allowedRegions: ['sidebar.top-bar', 'status-bar'],
      allowedSlots: ['sidebar.top-bar', 'status-bar'],
      defaultRegion: 'sidebar.footer-slot',
    });
    expect(unbackedFine.ok).toBe(false);
  });

  it('validates v3 manifests with overlay and paletteCommands while enforcing bounds', () => {
    const validV3 = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 3, id: 'pulse-v3' }),
      overlay: {
        kind: 'popup',
        widthPx: 480,
        heightPx: 360,
        anchor: 'right',
        closeOnBackdrop: true,
      },
      paletteCommands: [
        {
          id: 'open-pulse-overlay',
          title: 'Open Pulse Overlay',
          subtitle: 'Inspect live telemetry in a popup',
          keywords: ['pulse', 'overlay'],
          intent: { type: 'overlay.open', modId: 'pulse-v3', kind: 'popup', widthPx: 480 },
        },
        {
          id: 'set-filter',
          title: 'Filter Active',
          intent: { type: 'shared.set', key: 'pulse.filter', value: 'active' },
        },
      ],
    });
    expect(validV3.ok).toBe(true);
    if (validV3.ok) {
      expect(validV3.manifest.schemaVersion).toBe(3);
      expect(validV3.manifest.overlay).toEqual({
        kind: 'popup',
        widthPx: 480,
        heightPx: 360,
        anchor: 'right',
        closeOnBackdrop: true,
      });
      expect(validV3.manifest.paletteCommands).toHaveLength(2);
    }

    // Reject out-of-bounds overlay dimensions
    const badBounds = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 3 }),
      overlay: { kind: 'dialog', widthPx: 1800, heightPx: 100 },
    });
    expect(badBounds.ok).toBe(false);

    // Reject > 8 paletteCommands
    const tooManyCommands = validateModManifest({
      ...makeValidDeclarativeMod({ schemaVersion: 3 }),
      paletteCommands: Array.from({ length: 9 }, (_, i) => ({
        id: `cmd-${i}`,
        title: `Command ${i}`,
        intent: { type: 'overlay.close' as const },
      })),
    });
    expect(tooManyCommands.ok).toBe(false);
  });
});
