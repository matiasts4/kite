import { describe, expect, it } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import type { ChatItem } from '../../../../types';
import { ChatItemRow, groupTranscriptRows } from '../ChatItemRow';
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
  it('renders compact diffs and toggles full task list inline', () => {
    const items: ChatItem[] = [
      makeItem({ id: 'u1', kind: 'user', text: 'Ship live tasks' }),
      makeItem({
        id: 't1',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'update_steps',
        taskList: {
          tasks: [
            { content: 'Parse events', status: 'in_progress' },
            { content: 'Build HUD', status: 'pending' },
            { content: 'Run E2E', status: 'pending' },
          ],
        },
      }),
      makeItem({
        id: 't2',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'update_steps',
        taskList: {
          explanation: 'Moving to HUD slice',
          tasks: [
            { content: 'Parse events', status: 'completed' },
            { content: 'Build HUD', status: 'in_progress' },
            { content: 'Run E2E', status: 'pending' },
          ],
        },
      }),
    ];

    const proj = projectThreadTaskLists(items);
    const secondEntry = proj.byItemId.get('t2')!;

    render(<ChatItemRow item={items[2]!} taskListEntry={secondEntry} />);

    const row = screen.getByTestId('chat-task-timeline-row');
    expect(screen.getByTestId('chat-task-row-count').textContent).toBe('1/3');
    const diffs = screen.getByTestId('chat-task-row-diffs');
    expect(diffs.textContent).toContain('Completed Parse events');
    expect(diffs.textContent).toContain('Started Build HUD');

    // Expand full task list
    const trigger = row.querySelector('button.chat-task-row__trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const fullPanel = screen.getByTestId('chat-task-row-full');
    expect(fullPanel.textContent).toContain('Moving to HUD slice');
    expect(fullPanel.textContent).toContain('Parse events');
    expect(fullPanel.textContent).toContain('Build HUD');
    expect(fullPanel.textContent).toContain('Run E2E');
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
