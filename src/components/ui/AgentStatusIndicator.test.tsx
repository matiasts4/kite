import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import {
  AGENT_ACTIVITY_INDICATOR_COLOR_OPTIONS,
  AGENT_ACTIVITY_INDICATOR_OPTIONS,
  AgentStatusIndicator,
} from './AgentStatusIndicator';
import {
  readAgentActivityIndicatorColor,
  readAgentActivityIndicatorStyle,
  resetAgentActivityIndicatorCacheForTest,
  writeAgentActivityIndicatorColor,
  writeAgentActivityIndicatorStyle,
} from '../../lib/kitePrefs';
import { resolveAgentRoleKind, SubagentRoleIcon } from './SubagentRoleIcon';

describe('AgentStatusIndicator', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAgentActivityIndicatorCacheForTest();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('switches cleanly between running, backgroundWorking, waiting, completed, failed, and killed states', () => {
    const { rerender, container } = render(<AgentStatusIndicator status="running" size={14} />);
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'running');
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-variant', 'matrix-grid');
    expect(screen.getByTestId('agent-activity-matrix-grid')).toBeInTheDocument();

    rerender(<AgentStatusIndicator status="backgroundWorking" size={14} />);
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'backgroundWorking');
    expect(container.querySelectorAll('.agent-dot-bounce__dot')).toHaveLength(3);

    rerender(<AgentStatusIndicator status="waiting" toolName="run_command" size={14} />);
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'waiting');
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-attention-kind', 'terminal');
    expect(container.querySelector('.agent-status-attention__dot')).toBeInTheDocument();

    rerender(<AgentStatusIndicator status="completed" size={14} />);
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'completed');

    rerender(<AgentStatusIndicator status="completed" idleFallback={<span>3m</span>} size={14} />);
    expect(screen.getByText('3m')).toBeInTheDocument();

    rerender(<AgentStatusIndicator status="failed" size={14} />);
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'failed');

    rerender(<AgentStatusIndicator status="killed" size={14} />);
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'killed');
  });

  it('resolves distinct subagent and specialist role icons consistently', () => {
    expect(resolveAgentRoleKind({ typeName: 'browser', role: 'Web Helper' })).toBe('browser');
    expect(resolveAgentRoleKind({ typeName: 'research', role: 'Codebase Explorer' })).toBe('explore');
    expect(resolveAgentRoleKind({ role: 'Code & Security Auditor' })).toBe('review');
    expect(resolveAgentRoleKind({ id: 'architect', role: 'Software Architect' })).toBe('architect');
    expect(resolveAgentRoleKind({ id: 'debugger', role: 'Root-Cause Debugger' })).toBe('debug');
    expect(resolveAgentRoleKind({ id: 'backend', role: 'Backend & Systems' })).toBe('code');
    expect(resolveAgentRoleKind({ role: 'Swarm Coordinator' })).toBe('orchestrator');
    expect(resolveAgentRoleKind({ role: 'Worker' })).toBe('bot');

    const { rerender } = render(<SubagentRoleIcon typeName="research" role="Explorer" size={14} />);
    expect(screen.getByTestId('subagent-role-icon')).toHaveAttribute('data-role-kind', 'explore');

    rerender(<SubagentRoleIcon role="Auditor" size={14} />);
    expect(screen.getByTestId('subagent-role-icon')).toHaveAttribute('data-role-kind', 'review');
  });

  it('supports all 8 curated running variants, theme-accent/custom colors, and reactive updates', () => {
    expect(readAgentActivityIndicatorStyle()).toBe('matrix-grid');
    expect(readAgentActivityIndicatorColor()).toBe('status');
    expect(AGENT_ACTIVITY_INDICATOR_OPTIONS.map((o) => o.id)).toEqual([
      'matrix-grid',
      'signal-bars',
      'pulse-aura',
      'kite-diamond',
      'matrix-3x3',
      'wave-dots',
      'radar-sweep',
      'chevron-flow',
    ]);

    const { rerender } = render(<AgentStatusIndicator status="running" size={14} />);
    const htmlVariants = new Set(['matrix-grid', 'matrix-3x3', 'pulse-aura', 'signal-bars', 'wave-dots']);
    for (const option of AGENT_ACTIVITY_INDICATOR_OPTIONS) {
      rerender(<AgentStatusIndicator status="running" size={14} variant={option.id} />);
      expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-variant', option.id);
      const glyph = screen.getByTestId(`agent-activity-${option.id}`);
      expect(glyph).toBeInTheDocument();
      expect(glyph).toHaveAttribute('aria-hidden', 'true');
      if (htmlVariants.has(option.id)) {
        expect(glyph.tagName).toBe('SPAN');
      } else {
        expect(glyph.tagName.toLowerCase()).toBe('svg');
      }
    }

    rerender(<AgentStatusIndicator status="running" size={14} />);
    act(() => {
      writeAgentActivityIndicatorStyle('matrix-3x3');
      writeAgentActivityIndicatorColor('accent');
    });
    expect(readAgentActivityIndicatorStyle()).toBe('matrix-3x3');
    expect(readAgentActivityIndicatorColor()).toBe('accent');
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-variant', 'matrix-3x3');
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-color-mode', 'accent');
    expect(screen.getByTestId('agent-status-indicator')).toHaveStyle({
      color: 'var(--accent, #5c8fff)',
    });

    act(() => {
      writeAgentActivityIndicatorColor('#ff66aa');
    });
    expect(readAgentActivityIndicatorColor()).toBe('#ff66aa');
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-color-mode', '#ff66aa');
    expect(screen.getByTestId('agent-status-indicator')).toHaveStyle({ color: '#ff66aa' });

    localStorage.setItem('kite.agentActivityIndicator', 'orbit');
    window.dispatchEvent(new StorageEvent('storage', { key: 'kite.agentActivityIndicator' }));
    expect(readAgentActivityIndicatorStyle()).toBe('matrix-grid');
    localStorage.setItem('kite.agentActivityIndicatorColor', 'not-a-color');
    window.dispatchEvent(new StorageEvent('storage', { key: 'kite.agentActivityIndicatorColor' }));
    expect(readAgentActivityIndicatorColor()).toBe('status');
  });

  it('localizes indicator option labels, color labels, and status tooltips/aria-labels live across en and es', () => {
    expect(AGENT_ACTIVITY_INDICATOR_OPTIONS[0].label).toBe('Neural Matrix');
    expect(AGENT_ACTIVITY_INDICATOR_COLOR_OPTIONS[1].label).toBe('Theme accent');

    const { rerender } = render(<AgentStatusIndicator status="running" size={14} />);
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('title', 'Running');

    act(() => {
      setAppLocale('es');
    });

    expect(AGENT_ACTIVITY_INDICATOR_OPTIONS[0].label).toBe('Matriz neural');
    expect(AGENT_ACTIVITY_INDICATOR_COLOR_OPTIONS[1].label).toBe('Acento del tema');
    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('title', 'En ejecución');

    rerender(<AgentStatusIndicator status="failed" label="Run failed" size={14} />);
    expect(screen.getByRole('img', { name: 'Run failed' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(AGENT_ACTIVITY_INDICATOR_OPTIONS[0].label).toBe('Neural Matrix');
  });

  it('avoids per-mount getAnimations() churn and re-syncs looping animations on minimize/restore', async () => {
    const fakeAnimations = new WeakMap<Element, Array<Record<string, unknown>>>();
    const originalGetAnimations = Element.prototype.getAnimations;
    const originalRaf = window.requestAnimationFrame;

    const createMockAnimation = (startTime: number, iterations: number | typeof Infinity, playState = 'running') => ({
      startTime,
      playState,
      timeline: {},
      effect: {
        getTiming: () => ({ iterations }),
      },
    });

    const animA = createMockAnimation(1000, Infinity);
    const oneShotA = createMockAnimation(1000, 1);
    const pausedA = createMockAnimation(1000, Infinity, 'paused');
    const animB = createMockAnimation(2450, Infinity);
    const animC = createMockAnimation(4100, Infinity);
    let mountCount = 0;

    Object.defineProperty(Element.prototype, 'getAnimations', {
      configurable: true,
      writable: true,
      value: function (this: Element) {
        if (!fakeAnimations.has(this)) {
          mountCount += 1;
          if (mountCount === 1) {
            fakeAnimations.set(this, [animA, oneShotA, pausedA]);
          } else if (mountCount === 2) {
            fakeAnimations.set(this, [animB]);
          } else {
            fakeAnimations.set(this, [animC]);
          }
        }
        return fakeAnimations.get(this) ?? [];
      },
    });

    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });

    try {
      const view = render(
        <div>
          <AgentStatusIndicator status="running" variant="radar-sweep" size={12} />
        </div>,
      );

      // Per-mount useLayoutEffect MUST NOT call getAnimations() synchronously.
      expect(mountCount).toBe(0);
      expect(animA.startTime).toBe(1000);
      expect(oneShotA.startTime).toBe(1000);
      expect(pausedA.startTime).toBe(1000);

      view.rerender(
        <div>
          <AgentStatusIndicator status="running" variant="radar-sweep" size={12} />
          <AgentStatusIndicator status="running" variant="radar-sweep" size={12} />
        </div>,
      );
      expect(mountCount).toBe(0);

      await act(async () => {
        document.documentElement.setAttribute('data-window-state', 'minimized');
        await Promise.resolve();
      });
      view.rerender(
        <div>
          <AgentStatusIndicator status="running" variant="radar-sweep" size={12} />
          <AgentStatusIndicator status="running" variant="radar-sweep" size={12} />
          <AgentStatusIndicator status="running" variant="radar-sweep" size={12} />
        </div>,
      );
      expect(animC.startTime).toBe(4100);

      // Resuming from minimized re-syncs all active infinite CSS animations to startTime = 0.
      await act(async () => {
        document.documentElement.setAttribute('data-window-state', 'normal');
        await Promise.resolve();
      });

      expect(animA.startTime).toBe(0);
      expect(oneShotA.startTime).toBe(1000);
      expect(pausedA.startTime).toBe(1000);
      expect(animB.startTime).toBe(0);
      expect(animC.startTime).toBe(0);
    } finally {
      document.documentElement.removeAttribute('data-window-state');
      window.requestAnimationFrame = originalRaf;
      if (originalGetAnimations) {
        Object.defineProperty(Element.prototype, 'getAnimations', {
          configurable: true,
          writable: true,
          value: originalGetAnimations,
        });
      } else {
        delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
      }
    }
  });

  it('performs zero localStorage.getItem calls after initial pref read on steady-state rerenders', () => {
    resetAgentActivityIndicatorCacheForTest();
    // Prime cache once.
    render(<AgentStatusIndicator status="running" size={14} />);
    const getItemSpy = vi.spyOn(window.localStorage, 'getItem');
    const view = render(
      <div>
        {[0, 1, 2, 3, 4].map((idx) => (
          <AgentStatusIndicator key={idx} status="running" size={14} className="r-0" />
        ))}
      </div>,
    );
    for (let r = 1; r <= 10; r += 1) {
      view.rerender(
        <div>
          {[0, 1, 2, 3, 4].map((idx) => (
            <AgentStatusIndicator key={idx} status="running" size={14} className={`r-${r}`} />
          ))}
        </div>,
      );
    }
    const indicatorKeyCalls = getItemSpy.mock.calls.filter(([key]) =>
      String(key ?? '').toLowerCase().includes('agentactivityindicator'),
    );
    expect(indicatorKeyCalls).toHaveLength(0);
    getItemSpy.mockRestore();
  });
});
