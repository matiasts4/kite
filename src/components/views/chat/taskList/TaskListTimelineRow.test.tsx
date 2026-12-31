import { describe, expect, it } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import type { ChatItem } from '../../../../types';
import { ChatItemRow, groupTranscriptRows } from '../ChatItemRow';
import { getTranscriptRowKey } from '../pane/useTranscriptVirtualizer';
import { projectThreadTaskLists } from './taskListModel';

function makeItem(overrides: Partial<ChatItem> & { id: string; kind: ChatItem['kind'] }): ChatItem {
  return {
    text: '',
    title: null,
    detail: null,
    status: 'completed',
    streaming: false,
    exitCode: null,
    createdAtUnixMs: 1_700_000_000_000,
    attachments: [],
    ...overrides,
  };
}

describe('TaskListTimelineRow & ChatItemRow integration', () => {
  it('renders a calm 1-line collapsed living component without multi-line diffs and preserves expanded state across live in-burst updates', () => {
    const t1 = makeItem({
      id: 't1',
      kind: 'tool',
      toolKind: 'taskList',
      toolName: 'update_steps',
      taskList: {
        tasks: [
          { content: 'Parse events', status: 'in_progress', activeForm: 'Parsing events' },
          { content: 'Build HUD', status: 'pending' },
          { content: 'Run E2E', status: 'pending' },
        ],
      },
    });
    const t2 = makeItem({
      id: 't2',
      kind: 'tool',
      toolKind: 'taskList',
      toolName: 'update_steps',
      taskList: {
        explanation: 'Moving to HUD slice',
        tasks: [
          { content: 'Parse events', status: 'completed' },
          { content: 'Build HUD', status: 'in_progress', activeForm: 'Building HUD' },
          { content: 'Run E2E', status: 'pending' },
        ],
      },
    });
    const t3 = makeItem({
      id: 't3',
      kind: 'tool',
      toolKind: 'taskList',
      toolName: 'update_steps',
      taskList: {
        tasks: [
          { content: 'Parse events', status: 'completed' },
          { content: 'Build HUD', status: 'completed' },
          { content: 'Run E2E', status: 'completed' },
        ],
      },
    });

    const user = makeItem({ id: 'u1', kind: 'user', text: 'Ship live tasks' });
    const proj2 = projectThreadTaskLists([user, t1, t2]);
    const rows2 = groupTranscriptRows([user, t1, t2], 'th-task-row', proj2);
    const taskRow2 = rows2.find((r) => r.kind === 'item' && r.item.id === 't2')!;
    const key2 = getTranscriptRowKey(taskRow2);
    const entry2 = proj2.byItemId.get('t2')!;

    const { rerender } = render(
      <ChatItemRow key={key2} item={t2} taskListEntry={entry2} />,
    );

    const row = screen.getByTestId('chat-task-timeline-row');
    expect(row.getAttribute('data-tone')).toBe('active');
    expect(row.getAttribute('data-lifecycle-id')).toBe(entry2.lifecycleId);
    expect(screen.getByTestId('chat-task-row-count').textContent).toBe('1/3');
    // Strictly 1 calm collapsed line — zero multi-line diff clutter hanging below
    expect(screen.queryByTestId('chat-task-row-diffs')).toBeNull();
    expect(row.querySelector('.chat-task-row__headline')?.textContent).toBe('Building HUD');
    // Uses the shared settings-configured AgentStatusIndicator for active state
    expect(row.querySelectorAll('[data-testid="agent-status-indicator"][data-status="running"]').length).toBeGreaterThanOrEqual(1);

    // Expand full task list inline
    const trigger = row.querySelector('button.chat-task-row__trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const fullPanel = screen.getByTestId('chat-task-row-full');
    expect(fullPanel.textContent).toContain('Moving to HUD slice');
    expect(fullPanel.textContent).toContain('Parse events');
    expect(fullPanel.textContent).toContain('Building HUD');
    expect(fullPanel.textContent).toContain('Run E2E');
    expect(fullPanel.querySelector('[data-testid="agent-status-indicator"][data-status="running"]')).toBeTruthy();

    // Live update within the same lifecycle -> stable rowKey keeps drawer open and updates tone/count/headline
    const proj3 = projectThreadTaskLists([user, t1, t2, t3]);
    const rows3 = groupTranscriptRows([user, t1, t2, t3], 'th-task-row', proj3);
    const taskRow3 = rows3.find((r) => r.kind === 'item' && r.item.id === 't3')!;
    const key3 = getTranscriptRowKey(taskRow3);
    const entry3 = proj3.byItemId.get('t3')!;
    expect(key3).toBe(key2);

    rerender(<ChatItemRow key={key3} item={t3} taskListEntry={entry3} />);
    const updatedRow = screen.getByTestId('chat-task-timeline-row');
    expect(updatedRow.getAttribute('data-tone')).toBe('done');
    expect(screen.getByTestId('chat-task-row-count').textContent).toBe('3/3');
    expect(updatedRow.querySelector('.chat-task-row__headline')?.textContent).toBe('All done');
    expect(
      updatedRow.querySelector('button.chat-task-row__trigger')?.getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('surfaces failed tone and failed task headline on 1 line without multi-line diff list', () => {
    const failedItem = makeItem({
      id: 'tf',
      kind: 'tool',
      toolKind: 'taskList',
      toolName: 'update_steps',
      taskList: {
        tasks: [
          { content: 'Compile backend', status: 'completed' },
          { content: 'Verify E2E', status: 'failed' },
        ],
      },
    });
    const proj = projectThreadTaskLists([failedItem]);
    render(<ChatItemRow item={failedItem} taskListEntry={proj.byItemId.get('tf')!} />);
    const row = screen.getByTestId('chat-task-timeline-row');
    expect(row.getAttribute('data-tone')).toBe('failed');
    expect(screen.getByTestId('chat-task-row-count').textContent).toBe('1/2');
    expect(row.querySelector('.chat-task-row__headline')?.textContent).toContain('Verify E2E');
    expect(screen.queryByTestId('chat-task-row-diffs')).toBeNull();
  });

  it('keeps hidden plan_removed control items from splitting ChatWorkGroup bursts', () => {
    const items: ChatItem[] = [
      makeItem({ id: 'r1', kind: 'tool', toolName: 'read_file', title: 'Read a.ts' }),
      makeItem({
        id: 'clr',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: { planId: 'acp-plan:x', removed: true, tasks: [] },
      }),
      makeItem({ id: 'r2', kind: 'tool', toolName: 'read_file', title: 'Read b.ts' }),
    ];

    const rows = groupTranscriptRows(items);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe('work');
    if (rows[0]?.kind === 'work') {
      expect(rows[0].items.map((i) => i.id)).toEqual(['r1', 'r2']);
    }
  });
});
