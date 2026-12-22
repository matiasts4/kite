import { describe, expect, it } from 'vitest';
import { OPERATOR_NATIVE_TOOLS } from '../contract';
import { ARGOS_PRIMARY_AGENT_ID } from '../argosIdentity';
import {
  classifyIntentSuites,
  filterToolsBySuites,
  THREAD_LOCAL_BLOCKED_TOOL_NAMES,
  TOOL_SUITE_DEFINITIONS,
} from './toolSuites';

describe('toolSuites — Dynamic Intent Tool Pruning (S2/T2)', () => {
  it('defines the 7 intent suites and keeps conversational suite <= 2 tools', () => {
    expect(Object.keys(TOOL_SUITE_DEFINITIONS)).toEqual([
      'conversational',
      'inspect',
      'orchestration',
      'terminals',
      'tasks_routines',
      'workspace_ops',
      'director',
    ]);
    const convTools = filterToolsBySuites(['conversational']);
    expect(convTools.length).toBeLessThanOrEqual(2);
    expect(convTools.map((t) => t.function.name)).toEqual(
      expect.arrayContaining(['stay_silent', 'stop_speaking'])
    );
  });

  it('prunes conversational turns to 0-2 tools instead of full 22+ catalog', () => {
    const res = classifyIntentSuites('hola, ¿cómo viene el proyecto hoy?');
    expect(res.isConversational).toBe(true);
    expect(res.suites).toEqual(['conversational']);
    expect(res.tools.length).toBeLessThanOrEqual(2);
    expect(res.tools.length).toBeLessThan(OPERATOR_NATIVE_TOOLS.length);
  });

  it('selects inspect tools for read-only code/diff/history questions', () => {
    const res = classifyIntentSuites('revisa qué archivos cambiaron en git y los últimos runs');
    expect(res.suites).toContain('inspect');
    const names = res.tools.map((t) => t.function.name);
    expect(names).toContain('peek_changes');
    expect(names).toContain('peek_files');
    expect(names).not.toContain('open_terminals');
  });

  it('selects orchestration suite for subagent, thread, and proposal turns', () => {
    const res = classifyIntentSuites('lanza un subagente con claude para auditar auth');
    expect(res.suites).toContain('orchestration');
    const names = res.tools.map((t) => t.function.name);
    expect(names).toContain('spawn_subagent');
    expect(names).toContain('propose_task');
    expect(names).toContain('confirm_proposal');
  });

  it('selects terminals suite for terminal and pane layout commands', () => {
    const res = classifyIntentSuites('abre dos terminales e iguala los paneles');
    expect(res.suites).toContain('terminals');
    const names = res.tools.map((t) => t.function.name);
    expect(names).toContain('open_terminals');
    expect(names).toContain('manage_pane_layout');
  });

  it('dynamically filters against OPERATOR_NATIVE_TOOLS without failing on optional future tools', () => {
    const customCatalog = [
      ...OPERATOR_NATIVE_TOOLS,
      {
        type: 'function',
        function: {
          name: 'manage_tasks',
          description: 'Manage Kite Tasks',
          parameters: { type: 'object', properties: {} },
        },
      },
    ];
    const res = classifyIntentSuites('crea una tarea en tasks para revisar voice mode', undefined, customCatalog);
    expect(res.suites).toContain('tasks_routines');
    expect(res.tools.map((t) => t.function.name)).toContain('manage_tasks');
  });

  it('includes inspect_thread in inspect suite for thread diagnosis queries', () => {
    const res = classifyIntentSuites('qué pasó con el hilo de auth y por qué falló');
    expect(res.suites).toContain('inspect');
    expect(res.tools.map((t) => t.function.name)).toContain('inspect_thread');
  });

  it('includes director suite and progressive capability tools for Argos UI commands, and strips them for Bound Agents', () => {
    const argosRes = classifyIntentSuites('mostrame los agentes en ejecución y abrime el browser en localhost:5173');
    expect(argosRes.suites).toContain('director');
    const argosNames = argosRes.tools.map((t) => t.function.name);
    expect(argosNames).toContain('navigate_view');
    expect(argosNames).toContain('control_dock');
    expect(argosNames).toContain('control_thread_layout');
    expect(argosNames).toContain('open_browser');
    expect(argosNames).toContain('inspect_capability');
    expect(argosNames).toContain('run_capability');

    const agentRes = classifyIntentSuites(
      'abrí el browser y revisá el código',
      { workspaceId: 'ws-1', boundAgentId: 'agent-sentinel' }
    );
    expect(agentRes.suites).not.toContain('director');
    const agentNames = agentRes.tools.map((t) => t.function.name);
    expect(agentNames).not.toContain('navigate_view');
    expect(agentNames).not.toContain('control_dock');
    expect(agentNames).not.toContain('control_thread_layout');
    expect(agentNames).not.toContain('open_browser');
    expect(agentNames).not.toContain('inspect_capability');
    expect(agentNames).not.toContain('run_capability');

    const primaryArgosRes = classifyIntentSuites(
      'abrí el browser y revisá el código',
      { workspaceId: 'ws-1', boundAgentId: ARGOS_PRIMARY_AGENT_ID }
    );
    expect(primaryArgosRes.suites).toContain('director');
    expect(primaryArgosRes.tools.map((t) => t.function.name)).toContain('open_browser');
  });

  it('S2: includes inspect_thread when user asks to act on recommendations or inject follow-ups', () => {
    const res = classifyIntentSuites('aplica la recomendación 2 y respóndele con eso');
    expect(res.suites).toContain('inspect');
    expect(res.tools.map((t) => t.function.name)).toContain('inspect_thread');
  });

  it('keeps local director tools in thread_local while stripping cross-thread and global nav tools', () => {
    const threadLocalCtx = {
      workspaceId: 'ws-1',
      boundThreadId: 'thread-abc',
      directorMode: false,
      voiceAuthorityTier: 'thread_local' as const,
    };

    const res = classifyIntentSuites(
      'abrime el browser en localhost:5173 y cambiá de proyecto o hilo',
      threadLocalCtx
    );
    expect(res.suites).toContain('director');
    const names = res.tools.map((t) => t.function.name);
    expect(names).toContain('control_dock');
    expect(names).toContain('open_browser');
    expect(names).toContain('inspect_capability');
    expect(names).toContain('run_capability');
    for (const blocked of THREAD_LOCAL_BLOCKED_TOOL_NAMES) {
      expect(names).not.toContain(blocked);
    }
  });
});
