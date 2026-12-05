import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { TicketSnapshot } from '../../components/views/tickets/types';
import { invokeCommand } from '../ipc/core';
import { getTicketSnapshot } from '../ipc/tickets';
import {
  buildPlansBoardColumns,
  filterPlansBoardColumns,
  usePlansBoardData,
  type RawOddTaskFile,
} from './plansBoardData';

vi.mock('../ipc/core', () => ({
  invokeCommand: vi.fn(),
}));

vi.mock('../ipc/tickets', () => ({
  getTicketSnapshot: vi.fn(),
}));

describe('plansBoardData (S3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('merges tickets and Rust/camelCase ODD task files into Pending, In Progress, and Done columns', () => {
    const ticketsSnapshot: TicketSnapshot = {
      schemaVersion: 1,
      revision: 3,
      issues: [
        {
          id: 'T-1',
          uuid: 'u-1',
          title: 'Pending ticket',
          description: '',
          state: 'To Do',
          priority: 'High',
          assignee: null,
          delegate: 'claude',
          labels: [],
          sourceThreadId: 'thread-1',
          oddPath: 'odd/tasks/t1.md',
          createdAt: '2026-12-01T10:00:00Z',
          updatedAt: '2026-12-01T12:00:00Z',
        },
        {
          id: 'T-2',
          uuid: 'u-2',
          title: 'Active review ticket',
          description: '',
          state: 'Review',
          priority: 'Normal',
          assignee: null,
          delegate: null,
          labels: [],
          createdAt: '2026-12-01T10:00:00Z',
          updatedAt: '2026-12-02T12:00:00Z',
        },
        {
          id: 'T-3',
          uuid: 'u-3',
          title: 'Archived ticket',
          description: '',
          state: 'Done',
          priority: 'Low',
          assignee: null,
          delegate: null,
          labels: [],
          createdAt: '2026-12-01T10:00:00Z',
          updatedAt: '2026-12-02T12:00:00Z',
          archivedAt: '2026-12-03T00:00:00Z',
        },
      ],
    };

    const oddFiles: RawOddTaskFile[] = [
      {
        slug: 'stage-registry',
        title: 'Stage Registry',
        status: 'in_progress',
        engine: 'codex',
        relative_path: '.kite/tasks/stage-registry.md',
        total_checks: 4,
        completed_checks: 2,
        modified_at_unix_ms: 9999999999999,
      },
      {
        slug: 'done-spec',
        title: 'Completed Spec',
        status: 'verified',
        engine: 'grok',
        path: '.kite/tasks/done-spec.md',
        totalChecks: 3,
        completedChecks: 3,
        modifiedAtUnixMs: 1000,
      },
    ];

    const columns = buildPlansBoardColumns(ticketsSnapshot, oddFiles);

    expect(columns.pending).toHaveLength(1);
    expect(columns.pending[0]).toMatchObject({
      id: 'ticket:T-1',
      source: 'ticket',
      threadId: 'thread-1',
      path: 'odd/tasks/t1.md',
      engine: 'claude',
    });

    expect(columns['in-progress']).toHaveLength(2);
    expect(columns['in-progress'][0]).toMatchObject({
      id: 'spec:stage-registry',
      source: 'spec',
      completedChecks: 2,
      totalChecks: 4,
      path: '.kite/tasks/stage-registry.md',
      engine: 'codex',
    });
    expect(columns['in-progress'][1].id).toBe('ticket:T-2');

    expect(columns.done).toHaveLength(1);
    expect(columns.done[0]).toMatchObject({
      id: 'spec:done-spec',
      completedChecks: 3,
      totalChecks: 3,
    });
  });

  it('filters columns by query string and sourceFilter', () => {
    const columns = buildPlansBoardColumns(
      {
        schemaVersion: 1,
        revision: 1,
        issues: [
          {
            id: 'T-10',
            uuid: 'u-10',
            title: 'Fix sidebar focus',
            description: '',
            state: 'To Do',
            priority: 'Normal',
            assignee: null,
            delegate: null,
            labels: [],
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
          },
        ],
      },
      [
        {
          slug: 'sidebar-spec',
          title: 'Sidebar Spec',
          status: 'pending',
          relative_path: '.kite/tasks/sidebar-spec.md',
        },
      ]
    );

    const onlySpecs = filterPlansBoardColumns(columns, '', 'spec');
    expect(onlySpecs.pending.map((i) => i.id)).toEqual(['spec:sidebar-spec']);

    const searchTickets = filterPlansBoardColumns(columns, 'focus', 'ticket');
    expect(searchTickets.pending.map((i) => i.id)).toEqual(['ticket:T-10']);

    const noMatch = filterPlansBoardColumns(columns, 'nonexistent', 'all');
    expect(noMatch.pending).toHaveLength(0);
  });

  it('usePlansBoardData reports partial warnings and combined failures without silent catches', async () => {
    vi.mocked(getTicketSnapshot).mockResolvedValueOnce({
      schemaVersion: 1,
      revision: 1,
      issues: [
        {
          id: 'T-1',
          uuid: 'u-1',
          title: 'Live Ticket',
          description: '',
          state: 'In Progress',
          priority: 'Normal',
          assignee: null,
          delegate: null,
          labels: [],
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        },
      ],
    });
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error('IPC unavailable'));

    const { result } = renderHook(() => usePlansBoardData('C:\\repo'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.totalCount).toBe(1);
    expect(result.current.columns['in-progress']).toHaveLength(1);
    expect(result.current.error).toContain('Partial data loaded');
    expect(result.current.error).toContain('IPC unavailable');

    vi.mocked(getTicketSnapshot).mockRejectedValueOnce(new Error('Tickets offline'));
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error('Specs offline'));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.totalCount).toBe(0);
    expect(result.current.error).toContain('Tickets offline');
    expect(result.current.error).toContain('Specs offline');
  });
});
