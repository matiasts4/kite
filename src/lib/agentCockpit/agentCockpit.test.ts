import { describe, expect, it } from 'vitest';
import {
  buildNeedsYouReplyPayload,
  isNeedsYouStepShortcut,
  mergeNeedsYouQueue,
  stepNeedsYouSelection,
} from './needsYouQueue';
import {
  COCKPIT_SETTINGS_SUBPAGES,
  createCockpitSettingsNavState,
  getCockpitBreadcrumbs,
  handleCockpitEscape,
  navigateCockpitBack,
  navigateCockpitToSegment,
  openCockpitSettings,
  openCockpitSubpage,
} from './cockpitSettingsNav';

describe('needsYouQueue', () => {
  it('orders live approvals -> pending writes -> work items deterministically', () => {
    const queue = mergeNeedsYouQueue({
      workItems: [
        { id: 'work-old', title: 'Clarify scope', createdAtUnixMs: 100 },
        { id: 'work-new', title: 'Confirm release tag', createdAtUnixMs: 500 },
      ],
      pendingWrites: [
        { id: 'write-1', title: 'Save convention', createdAtUnixMs: 200 },
      ],
      liveApprovals: [
        { id: 'appr-1', title: 'Run test suite', threadId: 't-1', createdAtUnixMs: 50 },
      ],
    });

    expect(queue.map((item) => item.id)).toEqual([
      'appr-1',
      'write-1',
      'work-new',
      'work-old',
    ]);
    expect(queue.map((item) => item.priority)).toEqual([0, 1, 2, 2]);
  });

  it('breaks timestamp ties lexicographically by id', () => {
    const queue = mergeNeedsYouQueue({
      workItems: [
        { id: 'item-b', title: 'B', createdAtUnixMs: 100 },
        { id: 'item-a', title: 'A', createdAtUnixMs: 100 },
      ],
    });

    expect(queue.map((item) => item.id)).toEqual(['item-a', 'item-b']);
  });

  it('deduplicates by id and suppresses duplicate approvalRequestId entries', () => {
    const queue = mergeNeedsYouQueue({
      liveApprovals: [
        {
          id: 'live-1',
          title: 'Approve command',
          approvalRequestId: 'req-42',
          createdAtUnixMs: 300,
        },
      ],
      pendingWrites: [
        {
          id: 'live-1',
          title: 'Shadow duplicate id',
          createdAtUnixMs: 999,
        },
        {
          id: 'write-42',
          title: 'Duplicate by request id',
          approvalRequestId: 'req-42',
          createdAtUnixMs: 900,
        },
        {
          id: 'write-99',
          title: 'Unique write',
          approvalRequestId: 'req-99',
          createdAtUnixMs: 400,
        },
      ],
      workItems: [
        {
          id: 'work-42',
          title: 'Work shadow of live approval',
          approvalRequestId: 'req-42',
          createdAtUnixMs: 999,
        },
        {
          id: 'work-99',
          title: 'Work shadow of pending write',
          approvalRequestId: 'req-99',
          createdAtUnixMs: 999,
        },
        {
          id: 'work-unique',
          title: 'Needs quick answer',
          createdAtUnixMs: 100,
        },
      ],
    });

    expect(queue.map((item) => item.id)).toEqual([
      'live-1',
      'write-99',
      'work-unique',
    ]);
  });

  it('steps selection forward and backward with wrap-around', () => {
    const queue = mergeNeedsYouQueue({
      liveApprovals: [{ id: 'a', title: 'A' }],
      pendingWrites: [{ id: 'b', title: 'B' }],
      workItems: [{ id: 'c', title: 'C' }],
    });

    expect(stepNeedsYouSelection([], 'a', 'next')).toBeNull();
    expect(stepNeedsYouSelection(queue, null, 'next')).toBe('a');
    expect(stepNeedsYouSelection(queue, null, 'prev')).toBe('c');
    expect(stepNeedsYouSelection(queue, 'a', 'next')).toBe('b');
    expect(stepNeedsYouSelection(queue, 'c', 'next')).toBe('a');
    expect(stepNeedsYouSelection(queue, 'a', 'prev')).toBe('c');
    expect(stepNeedsYouSelection(queue, 'missing', 'next')).toBe('a');
  });

  it('detects Alt+Meta and Alt+Ctrl arrow shortcuts only', () => {
    expect(
      isNeedsYouStepShortcut({ altKey: true, metaKey: true, ctrlKey: false, key: 'ArrowDown' }),
    ).toBe('next');
    expect(
      isNeedsYouStepShortcut({ altKey: true, metaKey: false, ctrlKey: true, key: 'ArrowUp' }),
    ).toBe('prev');
    expect(
      isNeedsYouStepShortcut({ altKey: false, metaKey: true, ctrlKey: false, key: 'ArrowDown' }),
    ).toBeNull();
    expect(
      isNeedsYouStepShortcut({ altKey: true, metaKey: true, ctrlKey: false, key: 'Enter' }),
    ).toBeNull();
  });

  it('builds deterministic reply payloads and rejects blank replies', () => {
    const [liveItem, workItem] = mergeNeedsYouQueue({
      liveApprovals: [
        { id: 'live-1', title: 'Run build', threadId: 't-10', approvalRequestId: 'req-1' },
      ],
      workItems: [{ id: 'work-1', title: 'Pick target', threadId: 't-11' }],
    });

    expect(buildNeedsYouReplyPayload(workItem, 'reply', '   ', 1000)).toBeNull();
    expect(buildNeedsYouReplyPayload(workItem, 'reply', '  Ship it  ', 1000)).toEqual({
      itemId: 'work-1',
      source: 'work_item',
      action: 'reply',
      threadId: 't-11',
      approvalRequestId: null,
      text: 'Ship it',
      submittedAtUnixMs: 1000,
    });
    expect(buildNeedsYouReplyPayload(liveItem, 'approve', undefined, 2000)).toEqual({
      itemId: 'live-1',
      source: 'live_approval',
      action: 'approve',
      threadId: 't-10',
      approvalRequestId: 'req-1',
      text: null,
      submittedAtUnixMs: 2000,
    });
  });
});

describe('cockpitSettingsNav', () => {
  it('drills root -> settings -> subpage with breadcrumbs and scroll preservation', () => {
    const root = createCockpitSettingsNavState();
    expect(getCockpitBreadcrumbs('Atlas', root).map((s) => s.label)).toEqual(['Atlas']);

    const settings = openCockpitSettings(root, 240);
    expect(settings).toEqual({
      level: 'settings',
      subpage: null,
      scrollTop: 240,
      draftPreserved: true,
    });
    expect(getCockpitBreadcrumbs('Atlas', settings).map((s) => s.label)).toEqual([
      'Atlas',
      'Settings',
    ]);

    const subpage = openCockpitSubpage(settings, 'autonomy');
    expect(subpage.level).toBe('subpage');
    expect(subpage.subpage).toBe('autonomy');
    expect(subpage.scrollTop).toBe(240);
    expect(getCockpitBreadcrumbs('Atlas', subpage).map((s) => s.label)).toEqual([
      'Atlas',
      'Settings',
      'Autonomy & Trust',
    ]);
    expect(COCKPIT_SETTINGS_SUBPAGES.length).toBe(6);
  });

  it('handles Escape and direct breadcrumb navigation back to root', () => {
    const atSubpage = openCockpitSubpage(
      openCockpitSettings(createCockpitSettingsNavState(), 120),
      'memory',
    );

    const step1 = handleCockpitEscape(atSubpage);
    expect(step1.handled).toBe(true);
    expect(step1.next.level).toBe('settings');

    const step2 = handleCockpitEscape(step1.next);
    expect(step2.handled).toBe(true);
    expect(step2.next.level).toBe('root');
    expect(step2.next.scrollTop).toBe(120);

    const step3 = handleCockpitEscape(step2.next);
    expect(step3.handled).toBe(false);
    expect(navigateCockpitBack(step3.next).level).toBe('root');

    const jumpedRoot = navigateCockpitToSegment(atSubpage, {
      level: 'root',
      subpage: null,
    });
    expect(jumpedRoot.level).toBe('root');
    expect(jumpedRoot.scrollTop).toBe(120);
  });
});
