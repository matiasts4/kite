import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  acquireBrowserOcclusion,
  isBrowserGloballyOccluded,
  releaseBrowserOcclusion,
  resetBrowserOcclusionForTests,
} from './browserOcclusion';

const { mockSetBrowserGlobalOcclusion } = vi.hoisted(() => ({
  mockSetBrowserGlobalOcclusion: vi.fn(async () => ({
    ok: true,
    occluded: false,
    affected: 0,
  })),
}));

vi.mock('./ipc/browser', () => ({
  setBrowserGlobalOcclusion: mockSetBrowserGlobalOcclusion,
}));

describe('browserOcclusion ref-counted store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBrowserOcclusionForTests();
  });

  it('transitions native occlusion on 0->1 and 1->0 without redundant IPC calls', () => {
    expect(isBrowserGloballyOccluded()).toBe(false);

    const releaseFirst = acquireBrowserOcclusion('popover-1');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(true);

    acquireBrowserOcclusion('popover-2');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    releaseFirst();
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    releaseBrowserOcclusion('popover-2');
    expect(isBrowserGloballyOccluded()).toBe(false);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(2);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false);
  });
});
