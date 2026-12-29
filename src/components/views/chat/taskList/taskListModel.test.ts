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
    const lc = projection.byItemId.get('tu2')?.lifecycleId;
    expect(lc).toBeTruthy();
    expect(projection.byItemId.get('tc1')?.lifecycleId).toBe(lc);
    expect(projection.byItemId.get('tc1')?.isSuperseded).toBe(true);
    expect(projection.byItemId.get('tc2')?.isSuperseded).toBe(true);
    expect(projection.byItemId.get('tu1')?.isSuperseded).toBe(true);
    expect(projection.byItemId.get('tu2')?.isSuperseded).toBe(false);
    expect(projection.hiddenItemIds.has('tc1')).toBe(true);
    expect(projection.hiddenItemIds.has('tc2')).toBe(true);
    expect(projection.hiddenItemIds.has('tu1')).toBe(true);
    expect(projection.hiddenItemIds.has('tu2')).toBe(false);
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

  it('supersedes earlier snapshots within an ongoing lifecycle (including across open turns) and advances epoch after a terminal plan + later turn or explicit clear', () => {
    const items: ChatItem[] = [
      makeItem({ id: 'u1', kind: 'user', text: 'Build feature A' }),
      makeItem({
        id: 't1',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          tasks: [
            { content: 'Step 1', status: 'in_progress' },
            { content: 'Step 2', status: 'pending' },
          ],
        },
      }),
      makeItem({
        id: 't2',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          tasks: [
            { content: 'Step 1', status: 'completed' },
            { content: 'Step 2', status: 'in_progress' },
          ],
        },
      }),
      makeItem({ id: 'u2', kind: 'user', text: 'Finish step 2' }),
      makeItem({
        id: 't3',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          tasks: [
            { content: 'Step 1', status: 'completed' },
            { content: 'Step 2', status: 'completed' },
          ],
        },
      }),
      makeItem({ id: 'u3', kind: 'user', text: 'Start feature B' }),
      makeItem({
        id: 't4',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          tasks: [{ content: 'New B task', status: 'in_progress' }],
        },
      }),
      makeItem({
        id: 't-clear',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: { removed: true, tasks: [] },
      }),
      makeItem({
        id: 't5',
        kind: 'tool',
        toolKind: 'taskList',
        taskList: {
          tasks: [{ content: 'Post-clear task', status: 'pending' }],
        },
      }),
    ];

    const proj = projectThreadTaskLists(items);
    const e1 = proj.byItemId.get('t1')!;
    const e2 = proj.byItemId.get('t2')!;
    const e3 = proj.byItemId.get('t3')!;
    const e4 = proj.byItemId.get('t4')!;
    const e5 = proj.byItemId.get('t5')!;

    // Same ongoing lifecycle across turns 1 & 2 while open -> t1 & t2 superseded by t3
    expect(e1.lifecycleId).toBe(e2.lifecycleId);
    expect(e2.lifecycleId).toBe(e3.lifecycleId);
    expect(e1.isSuperseded).toBe(true);
    expect(e2.isSuperseded).toBe(true);
    expect(e3.isSuperseded).toBe(false);
    expect(proj.hiddenItemIds.has('t1')).toBe(true);
    expect(proj.hiddenItemIds.has('t2')).toBe(true);
    expect(proj.hiddenItemIds.has('t3')).toBe(false);

    // After terminal t3 + new human turn u3 -> new epoch; t3 stays preserved, t4 does not diff against t3
    expect(e4.lifecycleId).not.toBe(e3.lifecycleId);
    expect(e4.isSuperseded).toBe(false);
    expect(e4.previous).toBeUndefined();
    expect(proj.hiddenItemIds.has('t4')).toBe(false);

    // After explicit clear -> new epoch; t4 stays preserved and t5 starts fresh
    expect(e5.lifecycleId).not.toBe(e4.lifecycleId);
    expect(e5.isSuperseded).toBe(false);
    expect(e5.previous).toBeUndefined();
    expect(proj.hiddenItemIds.has('t-clear')).toBe(true);
    expect(proj.hiddenItemIds.has('t5')).toBe(false);
  });
});
