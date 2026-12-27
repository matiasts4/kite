import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import usageInsightsManifestJson from '../../../../template-packs/mods/usage-insights/mod.json';
import { resetExtensionSharedBusForTests } from '../../../lib/extensions/extensionSharedBus';
import * as usageIpc from '../../../lib/ipc/usage';
import {
  deriveLegacyModRuntimeData,
  publishModHostSlice,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import { MOD_INSERT_PROMPT_EVENT } from '../../../lib/mods/modIntentDispatcher';
import { validateModManifest, type KiteModManifest } from '../../../lib/mods/modSchema';
import { UsageInsightsMod } from './UsageInsightsMod';
import { formatUtcDayKey } from './usageInsightsHelpers';

const NOW_MS = Date.now();
const DAY_MS = 86_400_000;

function makeMockReport(): usageIpc.QuotaConsumptionReport {
  const today = formatUtcDayKey(NOW_MS);
  const yesterday = formatUtcDayKey(NOW_MS - DAY_MS);
  return {
    generatedAtMs: NOW_MS,
    period: 'all',
    providerFilter: 'all',
    originFilter: 'all',
    availableProviders: ['anthropic', 'openai'],
    summary: {
      totalTokens: 520_000,
      inputTokens: 340_000,
      outputTokens: 180_000,
      cachedTokens: 210_000,
      estimatedCostUsd: 11.4,
      totalQuotaDeltaPct: 24,
      turnCount: 38,
      threadCount: 4,
      totalDurationMs: 64_000,
      autonomousTokens: 120_000,
      autonomousSharePct: 23,
      manualTokens: 400_000,
      manualSharePct: 77,
      exactTurnCount: 38,
      estimatedTurnCount: 0,
      activeDays: 2,
      peakDay: {
        day: today,
        totalTokens: 320_000,
        manualTokens: 240_000,
        autonomousTokens: 80_000,
        quotaDeltaPct: 14,
        turnCount: 22,
      },
    },
    providers: [
      {
        provider: 'anthropic',
        totalTokens: 380_000,
        inputTokens: 250_000,
        outputTokens: 130_000,
        cachedTokens: 180_000,
        sharePct: 73,
        quotaDeltaPct: 16,
        estimatedCostUsd: 8.2,
        turnCount: 26,
        threadCount: 3,
      },
    ],
    agents: [],
    threads: [
      {
        threadId: 'th-1',
        title: 'Build Usage Insights',
        workspaceId: 'ws-1',
        agentId: null,
        agentName: null,
        routineId: null,
        origin: 'manual',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        totalTokens: 380_000,
        inputTokens: 250_000,
        outputTokens: 130_000,
        cachedTokens: 180_000,
        sharePct: 73,
        quotaDeltaPct: 16,
        estimatedCostUsd: 8.2,
        turnCount: 26,
        durationMs: 42_000,
        isEstimated: false,
        firstActiveAtMs: NOW_MS - DAY_MS,
        lastActiveAtMs: NOW_MS - 30_000,
        heavyReason: null,
      },
      {
        threadId: 'th-2',
        title: 'Refactor IPC',
        workspaceId: 'ws-1',
        agentId: null,
        agentName: null,
        routineId: null,
        origin: 'manual',
        provider: 'openai',
        model: 'gpt-5',
        totalTokens: 140_000,
        inputTokens: 90_000,
        outputTokens: 50_000,
        cachedTokens: 30_000,
        sharePct: 27,
        quotaDeltaPct: 8,
        estimatedCostUsd: 3.2,
        turnCount: 12,
        durationMs: 22_000,
        isEstimated: false,
        firstActiveAtMs: NOW_MS - 2 * DAY_MS,
        lastActiveAtMs: NOW_MS - DAY_MS,
        heavyReason: null,
      },
    ],
    days: [],
    heatmapDays: [
      {
        day: today,
        totalTokens: 320_000,
        quotaDeltaPct: 14,
        autonomousTokens: 80_000,
        manualTokens: 240_000,
      },
      {
        day: yesterday,
        totalTokens: 200_000,
        quotaDeltaPct: 10,
        autonomousTokens: 40_000,
        manualTokens: 160_000,
      },
    ],
  };
}

describe('UsageInsightsMod', () => {
  const validated = validateModManifest(usageInsightsManifestJson);
  const manifest: KiteModManifest = validated.ok
    ? validated.manifest
    : (usageInsightsManifestJson as unknown as KiteModManifest);

  beforeEach(() => {
    resetModHostStoreForTests();
    resetExtensionSharedBusForTests();
    vi.spyOn(usageIpc, 'getQuotaConsumptionReport').mockResolvedValue(makeMockReport());

    publishModHostSlice('context', {
      usedTokens: 48_000,
      maxTokens: 100_000,
      occupancyPct: 62,
      savedTokens: 19_000,
      savedPct: 34,
      activeThreadId: 'th-1',
      updatedAtMs: Date.now() - 45_000, // 4m 15s remaining
    });
    publishModHostSlice('session', {
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      activeThreadId: 'th-1',
      activeThreadTitle: 'Build Usage Insights',
      effectiveMode: 'chat',
      elapsedMinutes: 12,
      elapsedLabel: '12m',
      startedAtMs: Date.now() - 12 * 60_000,
    });
    publishModHostSlice('threads', [
      {
        id: 'th-1',
        title: 'Build Usage Insights',
        status: 'running',
        isActive: true,
        contextPct: 62,
        updatedAtMs: Date.now() - 45_000,
      },
    ]);
    publishModHostSlice('quotas', {
      lowestRemainingPct: 38,
      summaryPct: 38,
      statusTone: 'warn',
      activeLabel: 'Claude 5h',
      resetLabel: '2h 15m',
      resetAtMs: Date.now() + 2.25 * 3_600_000,
      providers: [
        {
          provider: 'anthropic',
          label: 'Claude 5h',
          remainingPct: 38,
          resetAtMs: Date.now() + 2.25 * 3_600_000,
          resetLabel: '2h 15m',
          tone: 'warn',
        },
      ],
      updatedAtMs: Date.now(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('validates template-packs/mods/usage-insights/mod.json against v3 modSchema', () => {
    const check = validateModManifest(usageInsightsManifestJson);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.manifest.schemaVersion).toBe(3);
    expect(check.manifest.id).toBe('usage-insights');
    expect(check.manifest.version).toBe('1.1.0');
    expect(check.manifest.overlay?.kind).toBe('dialog');
    expect(check.manifest.overlay?.widthPx).toBe(920);
    expect(check.manifest.overlay?.heightPx).toBe(620);
    expect(check.manifest.paletteCommands?.map((c) => c.id)).toEqual([
      'usage-insights-open',
      'usage-insights-recap',
    ]);
  });

  it('renders full dock dashboard with heatmap, stacked model chart, quotas, leaderboard, and Clear + Recap', async () => {
    const onPrompt = vi.fn();
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);

    render(
      <UsageInsightsMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={deriveLegacyModRuntimeData()}
        onAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('usage-insights-dock')).toBeTruthy();
    expect(screen.getByTestId('usage-insights-dashboard')).toBeTruthy();
    expect(screen.getByTestId('usage-insights-ctx-pct').textContent).toBe('62%');
    expect(screen.getByTestId('usage-insights-saved-pct').textContent).toBe('34%');
    expect(screen.getByTestId('usage-insights-heatmap-card')).toBeTruthy();
    expect(screen.getByTestId('usage-insights-stacked-card')).toBeTruthy();
    expect(screen.getByTestId('usage-insights-quotas-list')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByTestId('usage-insights-leaderboard')).toBeTruthy();
    });
    expect(within(screen.getByTestId('usage-insights-leaderboard')).getByText('claude-sonnet-4')).toBeTruthy();
    expect(within(screen.getByTestId('usage-insights-model-legend')).getByText('claude-sonnet-4')).toBeTruthy();

    // Hover a heatmap cell and verify tooltip updates
    const svg = screen.getByTestId('usage-insights-heatmap-svg');
    const cells = svg.querySelectorAll('rect.ui-heatmap-cell');
    expect(cells.length).toBe(371);
    fireEvent.mouseEnter(cells[cells.length - 1]);
    expect(screen.getByTestId('usage-insights-heatmap-tooltip').textContent).toContain('tokens');

    // Switch to Heatmap & Models tab to verify 26-week stacked SVG chart
    fireEvent.click(screen.getByRole('tab', { name: /Heatmap & Models/i }));
    expect(screen.getByTestId('usage-insights-stacked-svg')).toBeTruthy();
    expect(screen.getByTestId('usage-insights-model-legend')).toBeTruthy();

    // Switch to Quotas & Cache tab and click Clear + Recap
    fireEvent.click(screen.getByRole('tab', { name: /Quotas & Cache/i }));
    fireEvent.click(screen.getByTestId('usage-insights-clear-recap-btn'));

    expect(onPrompt).toHaveBeenCalledTimes(1);
    const detail = (onPrompt.mock.calls[0][0] as CustomEvent).detail;
    expect(detail).toMatchObject({
      text: '/compact',
      submit: true,
      source: 'usage-insights',
    });

    window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
  });

  it('renders compact titlebar.pill mode with warn tone >75% ctx and popover Clear + Recap trigger', () => {
    publishModHostSlice('threads', [
      {
        id: 'th-1',
        title: 'Hot thread',
        status: 'running',
        isActive: true,
        contextPct: 82,
        updatedAtMs: Date.now() - 40_000,
      },
    ]);
    const onPrompt = vi.fn();
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);

    render(
      <UsageInsightsMod
        manifest={manifest}
        region="status-bar"
        slot="titlebar.pill"
        data={deriveLegacyModRuntimeData()}
        onAction={vi.fn()}
      />
    );

    const trigger = screen.getByTestId('usage-insights-pill-trigger');
    expect(trigger.textContent).toContain('ctx 82%');
    expect(trigger.textContent).toContain('exp.');
    expect(trigger.getAttribute('data-tone')).toBe('warn');

    fireEvent.click(trigger);
    expect(screen.getByTestId('usage-insights-pill-popover')).toBeTruthy();

    fireEvent.click(screen.getByTestId('usage-insights-pill-recap-btn'));
    expect(onPrompt).toHaveBeenCalledTimes(1);
    expect((onPrompt.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
      text: '/compact',
      submit: true,
      source: 'usage-insights',
    });

    window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
  });

  it('renders compact sidebar and status-bar modes with Open Dashboard callback', () => {
    const onOpenInDock = vi.fn();
    const { rerender } = render(
      <UsageInsightsMod
        manifest={manifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={deriveLegacyModRuntimeData()}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );

    expect(screen.getByTestId('usage-insights-sidebar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('usage-insights-sidebar-open-btn'));
    expect(onOpenInDock).toHaveBeenCalledTimes(1);

    rerender(
      <UsageInsightsMod
        manifest={manifest}
        region="status-bar"
        slot="status-bar"
        data={deriveLegacyModRuntimeData()}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );
    fireEvent.click(screen.getByTestId('usage-insights-status-bar'));
    expect(onOpenInDock).toHaveBeenCalledTimes(2);
  });
});
