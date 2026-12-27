import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../../../../types';
import {
  diffTaskLists,
  extractTaskListMeta,
  isTaskListItem,
  projectThreadTaskLists,
  summarizeTaskListProgress,
} from './taskListModel';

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

describe('taskListModel', () => {
  it('extracts structured taskList metadata and legacy planUpdate markdown fallbacks', () => {
    const structured = makeItem({
      id: 'tl-1',
      kind: 'tool',
      toolKind: 'taskList',
      toolName: 'update_steps',
      taskList: {
        planId: 'acp-plan:main',
        sourceTool: 'update_steps',
        tasks: [
          { content: 'Audit parser', status: 'completed' },
          { content: 'Build Thread HUD', status: 'in_progress' },
        ],
      },
    });
    expect(isTaskListItem(structured)).toBe(true);
    expect(extractTaskListMeta(structured)?.tasks).toHaveLength(2);

    const legacyPlan = makeItem({
      id: 'plan-legacy',
      kind: 'tool',
      toolKind: 'planUpdate',
      title: 'Plan · Rollout plan',
      text: '- [completed] Inspect frames\n- [in_progress] Wire HUD\n- [pending] Run tests',
    });
    expect(isTaskListItem(legacyPlan)).toBe(true);
    const meta = extractTaskListMeta(legacyPlan);
    expect(meta?.explanation).toBe('Rollout plan');
    expect(meta?.tasks.map((t) => t.status)).toEqual(['completed', 'in_progress', 'pending']);
  });

  it('computes semantic diffs across updates including all 5 statuses and removals', () => {
    const prev = {
      sourceKey: 'tool:plan',
      tasks: [
        { content: 'Step 1', status: 'in_progress' as const },
        { content: 'Step 2', status: 'pending' as const },
        { content: 'Step 3', status: 'pending' as const },
        { content: 'Drop me', status: 'pending' as const },
      ],
    };
    const next = {
      sourceKey: 'tool:plan',
      tasks: [
        { content: 'Step 1', status: 'completed' as const },
        { content: 'Step 2', status: 'skipped' as const },
        { content: 'Step 3', status: 'failed' as const },
        { content: 'Step 4', status: 'in_progress' as const },
      ],
    };

    const changes = diffTaskLists(prev, next);
    expect(changes.map((c) => `${c.kind}:${c.task.content}`)).toEqual([
      'completed:Step 1',
      'skipped:Step 2',
      'failed:Step 3',
      'started:Step 4',
      'removed:Drop me',
    ]);
  });

  it('folds incremental TaskCreate and TaskUpdate calls into unified checklist snapshots', () => {
    const items: ChatItem[] = [
      makeItem({ id: 'u1', kind: 'user', text: 'Ship it' }),
      makeItem({
        id: 'tc1',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'TaskCreate',
        taskList: {
          tasks: [],
          sourceTool: 'task_create',
          op: { kind: 'create', taskId: '1', content: 'Write tests', activeForm: 'Writing tests', status: 'pending' },
        },
      }),
      makeItem({
        id: 'tc2',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'TaskCreate',
        taskList: {
          tasks: [],
          sourceTool: 'task_create',
          op: { kind: 'create', taskId: '2', content: 'Wire UI', status: 'pending' },
        },
      }),
      makeItem({
        id: 'tu1',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'TaskUpdate',
        taskList: {
          tasks: [],
          sourceTool: 'task_update',
          op: { kind: 'update', taskId: '1', status: 'in_progress' },
        },
      }),
      makeItem({
        id: 'tu2',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'TaskUpdate',
        taskList: {
          tasks: [],
          sourceTool: 'task_update',
          op: { kind: 'update', taskId: '2', status: 'deleted' },
        },
      }),
    ];

    const projection = projectThreadTaskLists(items);
    expect(projection.activeList?.tasks).toEqual([
      { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests', taskId: '1' },
    ]);
    expect(projection.byItemId.get('tu1')?.changes).toEqual([
      {
        kind: 'started',
        task: { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests', taskId: '1' },
      },
    ]);
    expect(projection.byItemId.get('tu2')?.changes).toEqual([
      {
        kind: 'removed',
        task: { content: 'Wire UI', status: 'pending', taskId: '2' },
      },
    ]);
  });

  it('respects plan_removed clears, ignores failed calls, and hides duplicate consecutive snapshots', () => {
    const items: ChatItem[] = [
      makeItem({ id: 'u1', kind: 'user', text: 'Plan work' }),
      makeItem({
        id: 't1',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          planId: 'acp-plan:a',
          tasks: [{ content: 'Build A', status: 'in_progress' }],
        },
      }),
      makeItem({
        id: 't1-dup',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          planId: 'acp-plan:a',
          tasks: [{ content: 'Build A', status: 'in_progress' }],
        },
      }),
      makeItem({
        id: 't-fail',
        kind: 'tool',
        toolKind: 'taskList',
        status: 'failed',
        taskList: {
          planId: 'acp-plan:a',
          tasks: [{ content: 'Corrupted', status: 'completed' }],
        },
      }),
      makeItem({
        id: 't-clear',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          planId: 'acp-plan:a',
          removed: true,
          tasks: [],
        },
      }),
    ];

    const projection = projectThreadTaskLists(items);
    expect(projection.activeList).toBeNull();
    expect(projection.hiddenItemIds.has('t1-dup')).toBe(true);
    expect(projection.hiddenItemIds.has('t-clear')).toBe(true);
    expect(projection.hiddenItemIds.has('t1')).toBe(false);
  });

  it('clears a finished task list once a later human turn starts, while keeping open task lists visible', () => {
    const finishedItems: ChatItem[] = [
      makeItem({ id: 'u1', kind: 'user', text: 'Turn 1' }),
      makeItem({
        id: 't1',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          tasks: [
            { content: 'Step 1', status: 'completed' },
            { content: 'Step 2', status: 'skipped' },
          ],
        },
      }),
    ];
    expect(projectThreadTaskLists(finishedItems).activeList?.tasks).toHaveLength(2);

    const afterTurn2 = [
      ...finishedItems,
      makeItem({ id: 'u2', kind: 'user', text: 'Turn 2' }),
    ];
    expect(projectThreadTaskLists(afterTurn2).activeList).toBeNull();

    const openAcrossTurns: ChatItem[] = [
      makeItem({ id: 'u1', kind: 'user', text: 'Turn 1' }),
      makeItem({
        id: 't1',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          tasks: [
            { content: 'Step 1', status: 'completed' },
            { content: 'Step 2', status: 'in_progress' },
          ],
        },
      }),
      makeItem({ id: 'u2', kind: 'user', text: 'Continue' }),
    ];
    const openProj = projectThreadTaskLists(openAcrossTurns);
    expect(openProj.activeList?.tasks).toHaveLength(2);

    const progress = summarizeTaskListProgress(openProj.activeList!);
    expect(progress.completed).toBe(1);
    expect(progress.inProgress).toBe(1);
    expect(progress.total).toBe(2);
    expect(progress.ratio).toBe(0.5);
    expect(progress.allTerminal).toBe(false);
    expect(progress.activeTask?.content).toBe('Step 2');
  });

  it('ignores in-flight empty snapshots so the HUD does not flicker off mid-stream', () => {
    const items: ChatItem[] = [
      makeItem({ id: 'u1', kind: 'user', text: 'Work' }),
      makeItem({
        id: 't1',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: { tasks: [{ content: 'Step 1', status: 'in_progress' }] },
      }),
      makeItem({
        id: 't2-inflight',
        kind: 'tool',
        toolKind: 'taskList',
        status: 'running',
        streaming: true,
        taskList: { tasks: [] },
      }),
    ];

    const projection = projectThreadTaskLists(items);
    expect(projection.activeList?.tasks).toHaveLength(1);
    expect(projection.hiddenItemIds.has('t2-inflight')).toBe(true);
  });
});
