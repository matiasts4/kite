import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ContextEconomySection,
  resetContextEconomyCacheForTest,
} from './ContextEconomySection';
import type { CtxEconomyConfigResponse } from '../../../lib/ipc/browser';

const mockIsTauri = vi.hoisted(() => vi.fn(() => true));

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    isTauriEnvironment: mockIsTauri,
  };
});

function makeEconomyResponse(overrides?: Partial<CtxEconomyConfigResponse>): CtxEconomyConfigResponse {
  return {
    ok: true,
    config: {
      enabled: true,
      shadow: false,
      loop_guard: 'on',
      loop_guard_level: 'default',
      loop_guard_nudges: 2,
      env_facts: 'envfacts',
      env_facts_propose_every: 3,
      env_facts_max_facts: 4,
      env_facts_max_tokens: 150,
      tool_prune: 'auto',
      tool_prune_evidence: 10,
      tool_prune_min_sessions: 2,
      tool_prune_sessions: 5,
      tool_prune_quiet_minutes: 60,
      history_import: false,
      fold_mode: 'auto',
      output_steering: true,
      verbosity_level: 2,
      effort_routing: true,
      reasoning_drop: true,
      image_rescale: true,
      image_rescale_max_dim: 1280,
    } as CtxEconomyConfigResponse['config'],
    facts: [{ key: 'os', value: 'windows' }] as unknown as CtxEconomyConfigResponse['facts'],
    toolPrune: { summary: { applied_count: 3 } },
    loopGuard: { nudges: 2 },
    ...overrides,
  };
}

describe('ContextEconomySection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTauri.mockReturnValue(true);
    resetContextEconomyCacheForTest();
  });

  afterEach(() => {
    resetContextEconomyCacheForTest();
  });

  it('renders switch knobs on all switches and updates segmented and switch controls', async () => {
    const user = userEvent.setup();
    const initial = makeEconomyResponse();
    const onUpdate = vi.fn().mockImplementation(async (req) => {
      const updates = req?.updates ?? {};
      return makeEconomyResponse({
        config: {
          ...initial.config!,
          loop_guard_level: updates.loopGuardLevel ?? initial.config!.loop_guard_level,
          shadow: updates.shadow ?? initial.config!.shadow,
        },
      });
    });

    const { container } = render(
      <ContextEconomySection initialState={initial} onUpdateEconomyConfig={onUpdate} />
    );

    const switches = container.querySelectorAll('button[role="switch"].ui-switch');
    expect(switches).toHaveLength(6);
    switches.forEach((sw) => {
      expect(sw.querySelector('.ui-switch__knob')).not.toBeNull();
    });

    await user.click(screen.getByTestId('ctx-economy-loop-level-aggressive'));
    expect(onUpdate).toHaveBeenCalledWith({ updates: { loopGuardLevel: 'aggressive' } });

    await user.click(screen.getByTestId('ctx-economy-shadow-switch'));
    expect(onUpdate).toHaveBeenCalledWith({ updates: { shadow: true } });

    await user.click(screen.getByTestId('ctx-economy-restore-tools-btn'));
    expect(onUpdate).toHaveBeenCalledWith({ restoreAllTools: true });
  });

  it('hydrates synchronously from module cache on remount', async () => {
    const loaded = makeEconomyResponse({
      config: {
        ...makeEconomyResponse().config!,
        loop_guard_level: 'conservative',
      },
    });
    const loadEconomyConfig = vi.fn().mockResolvedValue(loaded);

    const { unmount } = render(<ContextEconomySection loadEconomyConfig={loadEconomyConfig} />);
    await waitFor(() => {
      expect(loadEconomyConfig).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('ctx-economy-loop-level-conservative')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    unmount();

    const pendingRefresh = new Promise<CtxEconomyConfigResponse>(() => {});
    render(<ContextEconomySection loadEconomyConfig={() => pendingRefresh} />);
    expect(screen.getByTestId('ctx-economy-loop-level-conservative')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });
});
