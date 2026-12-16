import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_SHARED_PAYLOAD_BYTES,
  SHARED_STORAGE_PREFIX,
  deleteShared,
  getShared,
  isValidSharedKey,
  resetExtensionSharedBusForTests,
  setShared,
  subscribeShared,
  useExtensionSharedState,
} from './extensionSharedBus';

describe('extensionSharedBus', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
  });

  it('validates shared key format strictly', () => {
    expect(isValidSharedKey('review.active-tab')).toBe(true);
    expect(isValidSharedKey('mod:git-timeline:filter')).toBe(true);
    expect(isValidSharedKey('a1')).toBe(true);

    expect(isValidSharedKey('')).toBe(false);
    expect(isValidSharedKey('a')).toBe(false);
    expect(isValidSharedKey('InvalidUpper')).toBe(false);
    expect(isValidSharedKey('.leading-dot')).toBe(false);
    expect(isValidSharedKey('has space')).toBe(false);
    expect(isValidSharedKey('a'.repeat(97))).toBe(false);
  });

  it('stores, reads, updates, and deletes shared values with listener notifications', () => {
    const listener = vi.fn();
    const unsub = subscribeShared('workbench.selected-file', listener);

    expect(getShared('workbench.selected-file')).toBeUndefined();

    const res = setShared('workbench.selected-file', { path: 'src/App.tsx', line: 12 });
    expect(res).toEqual({ ok: true });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getShared('workbench.selected-file')).toEqual({ path: 'src/App.tsx', line: 12 });

    deleteShared('workbench.selected-file');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getShared('workbench.selected-file')).toBeUndefined();

    unsub();
    setShared('workbench.selected-file', { path: 'src/main.tsx' });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('recursively rejects __proto__, constructor, and prototype keys', () => {
    const withProto = JSON.parse('{"nested":{"__proto__":{"polluted":true}}}');
    expect(setShared('sec.proto', withProto)).toEqual({
      ok: false,
      error: 'Forbidden prototype key "__proto__"',
    });

    const withCtor = { items: [{ constructor: { prototype: {} } }] };
    expect(setShared('sec.ctor', withCtor)).toEqual({
      ok: false,
      error: 'Forbidden prototype key "constructor"',
    });

    const withPrototype = { prototype: 'bad' };
    expect(setShared('sec.prototype', withPrototype)).toEqual({
      ok: false,
      error: 'Forbidden prototype key "prototype"',
    });
  });

  it('rejects payloads exceeding 64 KiB JSON budget', () => {
    const oversized = 'x'.repeat(MAX_SHARED_PAYLOAD_BYTES + 10);
    const res = setShared('quota.oversized', oversized);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toMatch(/64\s*KiB/i);
    }
    expect(getShared('quota.oversized')).toBeUndefined();
  });

  it('persists optionally to sessionStorage under kite.ext.shared:<key>', () => {
    const res = setShared('stack.active-panel', 'diffs', { persist: true });
    expect(res).toEqual({ ok: true });
    expect(sessionStorage.getItem(`${SHARED_STORAGE_PREFIX}stack.active-panel`)).toBe('"diffs"');

    // Simulate fresh in-memory cache while sessionStorage still holds the persisted value
    const raw = sessionStorage.getItem(`${SHARED_STORAGE_PREFIX}stack.active-panel`);
    resetExtensionSharedBusForTests();
    sessionStorage.setItem(`${SHARED_STORAGE_PREFIX}stack.active-panel`, raw!);

    expect(getShared('stack.active-panel')).toBe('diffs');
    deleteShared('stack.active-panel');
    expect(sessionStorage.getItem(`${SHARED_STORAGE_PREFIX}stack.active-panel`)).toBeNull();
  });

  it('syncs React components via useExtensionSharedState', () => {
    const { result } = renderHook(() => useExtensionSharedState('ui.filter', 'all'));
    expect(result.current[0]).toBe('all');

    act(() => {
      result.current[1]('active');
    });
    expect(result.current[0]).toBe('active');
    expect(getShared('ui.filter')).toBe('active');

    act(() => {
      setShared('ui.filter', 'failed');
    });
    expect(result.current[0]).toBe('failed');
  });
});
