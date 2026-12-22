import { describe, expect, it } from 'vitest';
import {
  deriveMissionTitleFromPrompt,
  formatFunctionalRoleLabel,
  isBuiltinOrGenericRole,
  resolveSubagentPrimaryTitle,
  resolveSubagentRoleChip,
} from './subagentRoleLabels';

describe('subagentRoleLabels', () => {
  it('maps built-in Pack and specialist role slugs to clean functional labels', () => {
    expect(formatFunctionalRoleLabel('tracker')).toBe('Explorer');
    expect(formatFunctionalRoleLabel('hunter')).toBe('Implementer');
    expect(formatFunctionalRoleLabel('sentinel')).toBe('Reviewer');
    expect(formatFunctionalRoleLabel('scout')).toBe('UI QA');
    expect(formatFunctionalRoleLabel('watcher')).toBe('Monitor');
    expect(formatFunctionalRoleLabel('frontend')).toBe('Frontend');
    expect(formatFunctionalRoleLabel('backend')).toBe('Backend');
    expect(formatFunctionalRoleLabel('perf')).toBe('Performance');
    expect(formatFunctionalRoleLabel('browser')).toBe('Browser QA');
    expect(formatFunctionalRoleLabel('android')).toBe('Android QA');
    expect(formatFunctionalRoleLabel('subagent')).toBeNull();
    expect(formatFunctionalRoleLabel('worker')).toBeNull();
    expect(formatFunctionalRoleLabel('Codebase Explorer')).toBeNull();
  });

  it('derives crisp mission titles from prompts while stripping role boilerplate and markdown', () => {
    const prompt =
      'You are a Hunter implementation specialist. Edit only owned files.\n\n## Task: Fix draft tab spinner when switching tabs. Verify with Vitest.';
    expect(deriveMissionTitleFromPrompt(prompt)).toBe(
      'Fix draft tab spinner when switching tabs',
    );

    expect(
      deriveMissionTitleFromPrompt('[Subagent Role: sentinel]\n\nPlease audit IPC handler schemas — focus on dispatch'),
    ).toBe('Audit IPC handler schemas');

    expect(
      deriveMissionTitleFromPrompt('Por favor revisa los permisos de memoria en SQLite.'),
    ).toBe('Revisa los permisos de memoria en SQLite');
  });

  it('resolves primary title in priority order without repeating role slugs across parallel workers', () => {
    // 1. Explicit mission title takes priority over built-in role slug
    expect(
      resolveSubagentPrimaryTitle({
        title: 'Fix draft tab spinner',
        role: 'hunter',
        prompt: 'Investigate draft tab loading',
      }),
    ).toBe('Fix draft tab spinner');

    // 2. Built-in role slug without explicit title derives distinct mission titles per prompt
    expect(
      resolveSubagentPrimaryTitle({
        role: 'hunter',
        prompt: 'Add unit tests for subagent labels',
      }),
    ).toBe('Add unit tests for subagent labels');
    expect(
      resolveSubagentPrimaryTitle({
        role: 'sentinel',
        prompt: 'Audit IPC schema changes',
      }),
    ).toBe('Audit IPC schema changes');

    // 3. Free-form human-authored role title is preserved
    expect(
      resolveSubagentPrimaryTitle({
        role: 'API Auditor',
        prompt: 'Check endpoints',
      }),
    ).toBe('API Auditor');

    // 4. Built-in role slug with empty prompt falls back to functional role label
    expect(resolveSubagentPrimaryTitle({ role: 'hunter' })).toBe('Implementer');
    expect(resolveSubagentPrimaryTitle({ role: 'sentinel' })).toBe('Reviewer');
    expect(resolveSubagentPrimaryTitle({ role: 'tracker' })).toBe('Explorer');

    // 5. Generic role with no prompt uses localized fallback
    expect(resolveSubagentPrimaryTitle({ role: 'Subagent' }, 'Subagente')).toBe('Subagente');
    expect(isBuiltinOrGenericRole('hunter')).toBe(true);
    expect(isBuiltinOrGenericRole('API Auditor')).toBe(false);
  });

  it('computes functional role chip and suppresses duplicates matching primary title', () => {
    expect(resolveSubagentRoleChip('hunter', 'Fix draft tab spinner')).toBe('Implementer');
    expect(resolveSubagentRoleChip('sentinel', 'Audit IPC schemas')).toBe('Reviewer');
    expect(resolveSubagentRoleChip('tracker', 'Map auth routes')).toBe('Explorer');

    // Suppress when functional label matches primary title
    expect(resolveSubagentRoleChip('hunter', 'Implementer')).toBeNull();
    expect(resolveSubagentRoleChip('reviewer', 'Reviewer')).toBeNull();

    // Suppress provider/generic typeName noise
    expect(resolveSubagentRoleChip('API Auditor', 'API Auditor', 'antigravity', 'antigravity')).toBeNull();
    expect(resolveSubagentRoleChip('API Auditor', 'API Auditor', 'worker', 'codex')).toBeNull();
  });
});
