import { describe, expect, it } from 'vitest';
import { parseRecoveredThread } from './recovery';

describe('parseRecoveredThread pendingApprovals', () => {
  it('recovers full FIFO pendingApprovals array when present', () => {
    const recovered = parseRecoveredThread({
      thread: {
        id: 'thread-1',
        title: 'VPS Deploy',
        status: 'waiting',
        items: [],
        pendingApproval: { id: 'req-1', toolName: 'bash', title: 'First SCP' },
        pendingApprovals: [
          { id: 'req-1', toolName: 'bash', title: 'First SCP', risk: 'command' },
          { id: 'req-2', toolName: 'bash', title: 'Second SCP', risk: 'command' },
        ],
      },
      events: [],
    });

    expect(recovered).not.toBeNull();
    expect(recovered!.thread.pendingApprovals.map((a) => a.id)).toEqual(['req-1', 'req-2']);
  });

  it('falls back to legacy single pendingApproval when pendingApprovals is absent', () => {
    const recovered = parseRecoveredThread({
      thread: {
        id: 'thread-legacy',
        title: 'Legacy',
        status: 'waiting',
        items: [],
        pendingApproval: { id: 'req-legacy', toolName: 'bash', title: 'Legacy cmd' },
      },
      events: [],
    });

    expect(recovered).not.toBeNull();
    expect(recovered!.thread.pendingApprovals.map((a) => a.id)).toEqual(['req-legacy']);
  });
});
