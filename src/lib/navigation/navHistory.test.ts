import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_NAV_HISTORY_ENTRIES,
  canGoBack,
  canGoForward,
  createNavHistoryState,
  goBack,
  goForward,
  pushNavEntry,
  useNavigationHistory,
  type NavHistoryEntry,
} from './navHistory';

describe('navHistory pure stack operations', () => {
  it('deduplicates consecutive identical targets and supports back/forward', () => {
    let state = createNavHistoryState();
    expect(canGoBack(state)).toBe(false);
    expect(canGoForward(state)).toBe(false);

    state = pushNavEntry(state, { kind: 'thread', id: 't1', workspaceId: 'w1', ts: 1 });
    const deduped = pushNavEntry(state, { kind: 'thread', id: 't1', workspaceId: 'w1', ts: 2 });
    expect(deduped).toBe(state);
    expect(state.entries).toHaveLength(1);

    state = pushNavEntry(state, { kind: 'agent', id: 'a1', workspaceId: 'w1', ts: 3 });
    state = pushNavEntry(state, { kind: 'code', id: 'c1', workspaceId: 'w1', ts: 4 });
    expect(state.index).toBe(2);
    expect(canGoBack(state)).toBe(true);
    expect(canGoForward(state)).toBe(false);

    const back1 = goBack(state);
    expect(back1.entry?.id).toBe('a1');
    expect(canGoForward(back1.state)).toBe(true);

    // Pushing after going back truncates forward history
    const branched = pushNavEntry(back1.state, { kind: 'workspace', id: 'w2', ts: 5 });
    expect(branched.entries.map((e) => e.id)).toEqual(['t1', 'a1', 'w2']);
    expect(canGoForward(branched)).toBe(false);

    const back2 = goBack(branched);
    const fwd = goForward(back2.state);
    expect(fwd.entry?.id).toBe('w2');
  });

  it('enforces the 50-entry bounded stack cap', () => {
    let state = createNavHistoryState();
    for (let i = 0; i < MAX_NAV_HISTORY_ENTRIES + 12; i += 1) {
      state = pushNavEntry(state, { kind: 'thread', id: `t-${i}`, ts: i });
    }
    expect(state.entries).toHaveLength(MAX_NAV_HISTORY_ENTRIES);
    expect(state.entries[0]?.id).toBe('t-12');
    expect(state.entries[state.entries.length - 1]?.id).toBe('t-61');
    expect(state.index).toBe(MAX_NAV_HISTORY_ENTRIES - 1);
  });
});

describe('useNavigationHistory', () => {
  it('handles Alt+ArrowLeft and Alt+ArrowRight shortcuts and ignores text inputs', () => {
    const navigated: NavHistoryEntry[] = [];
    const onNavigate = vi.fn((entry: NavHistoryEntry) => navigated.push(entry));

    const { result } = renderHook(() => useNavigationHistory(onNavigate));

    act(() => {
      result.current.push({ kind: 'thread', id: 't1', label: 'First' });
      result.current.push({ kind: 'thread', id: 't2', label: 'Second' });
    });

    expect(result.current.canBack).toBe(true);
    expect(result.current.canForward).toBe(false);

    // Fire Alt+ArrowLeft on window -> navigates back to t1
    act(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        altKey: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });

    expect(navigated.map((e) => e.id)).toEqual(['t1']);
    expect(result.current.canForward).toBe(true);

    // Fire Alt+ArrowRight from an INPUT element -> should be ignored
    const input = document.createElement('input');
    document.body.appendChild(input);
    act(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
    document.body.removeChild(input);
    expect(navigated.map((e) => e.id)).toEqual(['t1']);

    // Fire Alt+ArrowRight on window -> navigates forward to t2
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, cancelable: true })
      );
    });
    expect(navigated.map((e) => e.id)).toEqual(['t1', 't2']);
  });
});
