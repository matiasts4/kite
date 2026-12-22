import { beforeEach, describe, expect, it } from 'vitest';
import {
  THREAD_VIEW_ASSOCIATION_STORAGE_KEY,
  areThreadsAssociated,
  associateThreadIntoView,
  disassociateThreadFromView,
  getAssociatedThreadsForView,
  getWorkbenchScopeIdForThread,
  rebindThreadAssociation,
  resetThreadViewAssociationsForTests,
  resolveViewAnchorForThread,
} from './threadViewAssociation';

describe('threadViewAssociation', () => {
  beforeEach(() => {
    localStorage.clear();
    resetThreadViewAssociationsForTests();
  });

  it('isolates unassociated threads onto independent scopes by default', () => {
    expect(resolveViewAnchorForThread('t-1')).toBe('t-1');
    expect(resolveViewAnchorForThread('t-2')).toBe('t-2');
    expect(resolveViewAnchorForThread(null)).toBeNull();
    expect(getWorkbenchScopeIdForThread('t-1')).toBe('thread:t-1');
    expect(getWorkbenchScopeIdForThread('t-2')).toBe('thread:t-2');
    expect(getWorkbenchScopeIdForThread(null)).toBe('thread:none');
    expect(areThreadsAssociated('t-1', 't-2')).toBe(false);
  });

  it('fuses threads symmetrically on explicit association and separates cleanly when non-anchor closes', () => {
    const anchor = associateThreadIntoView('t-1', 't-2');
    expect(anchor).toBe('t-1');
    expect(areThreadsAssociated('t-1', 't-2')).toBe(true);
    expect(areThreadsAssociated('t-1', 't-3')).toBe(false);
    expect(getWorkbenchScopeIdForThread('t-1')).toBe('thread:t-1');
    expect(getWorkbenchScopeIdForThread('t-2')).toBe('thread:t-1');
    expect(getAssociatedThreadsForView('t-2')).toEqual(['t-1', 't-2']);
    expect(localStorage.getItem(THREAD_VIEW_ASSOCIATION_STORAGE_KEY)).toContain('t-2');

    const res = disassociateThreadFromView('t-2', ['t-1']);
    expect(res).toEqual({
      previousAnchor: 't-1',
      nextAnchor: 't-1',
      anchorChanged: false,
      previousScopeId: 'thread:t-1',
      nextScopeId: 'thread:t-1',
    });
    expect(areThreadsAssociated('t-1', 't-2')).toBe(false);
    expect(getWorkbenchScopeIdForThread('t-1')).toBe('thread:t-1');
    expect(getWorkbenchScopeIdForThread('t-2')).toBe('thread:t-2');
    expect(localStorage.getItem(THREAD_VIEW_ASSOCIATION_STORAGE_KEY)).toBeNull();
  });

  it('promotes surviving thread to anchor when original anchor is closed (symmetric fusion)', () => {
    associateThreadIntoView('t-1', 't-2');
    associateThreadIntoView('t-1', 't-3');
    expect(getWorkbenchScopeIdForThread('t-3')).toBe('thread:t-1');

    // Closing t-1 promotes t-2 to anchor while keeping t-2 and t-3 fused together; t-1 separates cleanly.
    const res = disassociateThreadFromView('t-1', ['t-2', 't-3']);
    expect(res).toEqual({
      previousAnchor: 't-1',
      nextAnchor: 't-2',
      anchorChanged: true,
      previousScopeId: 'thread:t-1',
      nextScopeId: 'thread:t-2',
    });
    expect(areThreadsAssociated('t-1', 't-2')).toBe(false);
    expect(areThreadsAssociated('t-2', 't-3')).toBe(true);
    expect(getWorkbenchScopeIdForThread('t-1')).toBe('thread:t-1');
    expect(getWorkbenchScopeIdForThread('t-2')).toBe('thread:t-2');
    expect(getWorkbenchScopeIdForThread('t-3')).toBe('thread:t-2');
  });

  it('detaches a thread from an older fusion when manually added into a new view', () => {
    associateThreadIntoView('t-1', 't-2');
    associateThreadIntoView('t-3', 't-2');

    expect(areThreadsAssociated('t-1', 't-2')).toBe(false);
    expect(areThreadsAssociated('t-3', 't-2')).toBe(true);
    expect(getWorkbenchScopeIdForThread('t-1')).toBe('thread:t-1');
    expect(getWorkbenchScopeIdForThread('t-2')).toBe('thread:t-3');
  });

  it('rebinds draft materialization both solo and inside a fused view', () => {
    const solo = rebindThreadAssociation('draft-abc', 'real-1');
    expect(solo).toEqual({
      previousAnchor: 'draft-abc',
      nextAnchor: 'real-1',
      anchorChanged: true,
      previousScopeId: 'thread:draft-abc',
      nextScopeId: 'thread:real-1',
    });

    // Fused draft member inside t-1's view stays fused under t-1 after materialization
    associateThreadIntoView('t-1', 'draft-xyz');
    const memberRebind = rebindThreadAssociation('draft-xyz', 'real-2');
    expect(memberRebind).toEqual({
      previousAnchor: 't-1',
      nextAnchor: 't-1',
      anchorChanged: false,
      previousScopeId: 'thread:t-1',
      nextScopeId: 'thread:t-1',
    });
    expect(areThreadsAssociated('t-1', 'real-2')).toBe(true);

    // Fused anchor draft upgrades anchor to real-3 while preserving member t-4
    associateThreadIntoView('draft-owner', 't-4');
    const anchorRebind = rebindThreadAssociation('draft-owner', 'real-3');
    expect(anchorRebind).toEqual({
      previousAnchor: 'draft-owner',
      nextAnchor: 'real-3',
      anchorChanged: true,
      previousScopeId: 'thread:draft-owner',
      nextScopeId: 'thread:real-3',
    });
    expect(areThreadsAssociated('real-3', 't-4')).toBe(true);
    expect(getWorkbenchScopeIdForThread('t-4')).toBe('thread:real-3');
  });
});
