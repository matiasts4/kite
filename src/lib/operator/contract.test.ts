import { describe, expect, it } from 'vitest';
import {
  ActionSchema,
  ProposeTaskActionSchema,
  RefineProposalActionSchema,
} from './contract';

describe('Proposal targetKind normalization (S1)', () => {
  it('normalizes planner aliases such as spawn_subagent into canonical targetKind values', () => {
    const cases: Array<[string, 'subagent' | 'thread' | 'agent' | 'terminal']> = [
      ['spawn_subagent', 'subagent'],
      ['SUB_AGENT', 'subagent'],
      ['sub-agent', 'subagent'],
      ['worker', 'subagent'],
      ['launch_thread', 'thread'],
      ['new_thread', 'thread'],
      ['launch_agent', 'agent'],
      ['run_agent', 'agent'],
      ['open_terminals', 'terminal'],
      ['pty', 'terminal'],
      ['shell', 'terminal'],
    ];

    for (const [alias, expected] of cases) {
      const parsed = ProposeTaskActionSchema.parse({
        type: 'propose_task',
        targetKind: alias,
        title: 'Revisar pipeline de voz',
        taskBrief: 'Inspeccionar módulos de voz y audio.',
      });
      expect(parsed.targetKind).toBe(expected);

      const refined = RefineProposalActionSchema.parse({
        type: 'refine_proposal',
        targetKind: alias,
      });
      expect(refined.targetKind).toBe(expected);
    }
  });

  it('defaults empty or omitted targetKind on propose_task to subagent and accepts ActionSchema union', () => {
    const fromUnion = ActionSchema.parse({
      type: 'propose_task',
      targetKind: 'spawn_subagent',
      title: 'Explorar audio',
      taskBrief: 'Validar ducking.',
    });
    expect(fromUnion.type).toBe('propose_task');
    if (fromUnion.type === 'propose_task') {
      expect(fromUnion.targetKind).toBe('subagent');
    }

    const fromEmpty = ProposeTaskActionSchema.parse({
      type: 'propose_task',
      targetKind: '   ',
      title: 'Explorar audio',
      taskBrief: 'Validar ducking.',
    });
    expect(fromEmpty.targetKind).toBe('subagent');
  });

  it('still rejects unknown non-alias targetKind values and prototype keys', () => {
    for (const bad of ['unknown_channel', 'constructor', 'toString', '__proto__']) {
      expect(() =>
        ProposeTaskActionSchema.parse({
          type: 'propose_task',
          targetKind: bad,
          title: 'Invalid',
          taskBrief: 'Invalid target',
        })
      ).toThrow();
    }
  });

  it('validates inspect_thread and batched peek_files schemas with flat native tool definitions', async () => {
    const { OPERATOR_NATIVE_TOOLS } = await import('./contract');

    const inspectParsed = ActionSchema.parse({
      type: 'inspect_thread',
      query: 'auth refactor',
      maxTurns: 6,
      includeTools: true,
      includeSubagents: true,
    });
    expect(inspectParsed.type).toBe('inspect_thread');

    const peekBatched = ActionSchema.parse({
      type: 'peek_files',
      paths: ['src/a.ts', 'src/b.ts'],
      ranges: ['src/a.ts:1-20'],
      mode: 'signatures',
    });
    expect(peekBatched.type).toBe('peek_files');

    const inspectTool = OPERATOR_NATIVE_TOOLS.find((t) => t.function.name === 'inspect_thread');
    expect(inspectTool).toBeDefined();
    for (const prop of Object.values((inspectTool!.function.parameters as any).properties)) {
      expect(Array.isArray((prop as any).type)).toBe(false);
    }
  });
});
