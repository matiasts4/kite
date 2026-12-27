import React, { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isElementVisiblyMounted,
  isWindowVisiblyActive,
  subscribeWindowResume,
} from './windowVisibility';
import { areModValuesEqual, publishSlicesIfChanged } from './useModHostDataPublisher';
import { getModHostSlice } from '../../lib/mods/modHostContext';
import { ElapsedClock } from '../layout-composer/MissionHeaderBand';
import { CenterShellHeader } from '../chrome/CenterShellHeader';
import { AppModals } from './AppModals';
import { AppWorkbenchAdapter } from './AppWorkbenchAdapter';
import { WorkbenchHost } from '../workbench/WorkbenchHost';
import { LayoutShellComposer } from '../layout-composer/LayoutShellComposer';

const REACT_MEMO_TYPE = Symbol.for('react.memo');

describe('app shell perf & visibility gating (S3 / T4)', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.documentElement.removeAttribute('data-window-state');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
  });

  it('isWindowVisiblyActive respects visibilityState and data-window-state=minimized', () => {
    expect(isWindowVisiblyActive()).toBe(true);

    document.documentElement.setAttribute('data-window-state', 'minimized');
    expect(isWindowVisiblyActive()).toBe(false);

    document.documentElement.removeAttribute('data-window-state');
    expect(isWindowVisiblyActive()).toBe(true);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    expect(isWindowVisiblyActive()).toBe(false);
  });

  it('isElementVisiblyMounted detects hidden mode layers and aria-hidden containers', () => {
    const visibleLayer = document.createElement('div');
    visibleLayer.className = 'mode-layer mode-layer--visible';
    const child = document.createElement('div');
    visibleLayer.appendChild(child);
    document.body.appendChild(visibleLayer);
    expect(isElementVisiblyMounted(child)).toBe(true);

    visibleLayer.className = 'mode-layer';
    expect(isElementVisiblyMounted(child)).toBe(false);

    visibleLayer.className = 'mode-layer mode-layer--visible';
    visibleLayer.setAttribute('aria-hidden', 'true');
    expect(isElementVisiblyMounted(child)).toBe(false);

    document.body.removeChild(visibleLayer);
  });

  it('subscribeWindowResume fires only on hidden -> visible transitions', () => {
    let visibility = 'hidden';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    const onResume = vi.fn();
    const unsub = subscribeWindowResume(onResume);

    document.dispatchEvent(new Event('visibilitychange'));
    expect(onResume).toHaveBeenCalledTimes(0);

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onResume).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new Event('visibilitychange'));
    expect(onResume).toHaveBeenCalledTimes(1);

    unsub();
  });

  it('areModValuesEqual ignores updatedAtMs and detects structural diffs without JSON.stringify', () => {
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    expect(
      areModValuesEqual(
        { branch: 'main', changedCount: 2, updatedAtMs: 100 },
        { branch: 'main', changedCount: 2, updatedAtMs: 999 }
      )
    ).toBe(true);

    expect(
      areModValuesEqual(
        { branch: 'main', changedCount: 2, updatedAtMs: 100 },
        { branch: 'main', changedCount: 3, updatedAtMs: 100 }
      )
    ).toBe(false);

    expect(
      areModValuesEqual(
        [{ id: 'a', status: 'idle' }],
        [{ id: 'a', status: 'running' }]
      )
    ).toBe(false);

    expect(stringifySpy).not.toHaveBeenCalled();
    stringifySpy.mockRestore();
  });

  it('publishSlicesIfChanged skips publishing when only updatedAtMs changes', () => {
    const current = getModHostSlice('git');
    const changed = publishSlicesIfChanged({
      git: {
        ...current,
        updatedAtMs: (current.updatedAtMs ?? 0) + 12345,
      },
    });
    expect(changed).toBe(false);
  });

  it('ElapsedClock ticks independently of its parent and pauses while minimized', async () => {
    vi.useFakeTimers();
    const anchorMs = Date.now();
    let parentRenders = 0;

    const Wrapper: React.FC = () => {
      parentRenders += 1;
      const [, setTick] = useState(0);
      return (
        <div>
          <ElapsedClock startAnchorMs={anchorMs} />
          <button type="button" onClick={() => setTick((n) => n + 1)}>
            noop
          </button>
        </div>
      );
    };

    render(<Wrapper />);
    expect(parentRenders).toBe(1);
    expect(screen.getByTestId('mission-elapsed-clock').textContent).toContain('00:00');

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(parentRenders).toBe(1);
    expect(screen.getByTestId('mission-elapsed-clock').textContent).toContain('00:03');

    await act(async () => {
      document.documentElement.setAttribute('data-window-state', 'minimized');
      await Promise.resolve();
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('mission-elapsed-clock').textContent).toContain('00:03');

    await act(async () => {
      document.documentElement.removeAttribute('data-window-state');
      await Promise.resolve();
    });
    expect(screen.getByTestId('mission-elapsed-clock').textContent).toContain('00:08');
  });

  it('exports React.memo wrappers for shell boundaries', () => {
    expect((CenterShellHeader as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE);
    expect((AppModals as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE);
    expect((AppWorkbenchAdapter as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE);
    expect((WorkbenchHost as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE);
    expect((LayoutShellComposer as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE);
  });
});
