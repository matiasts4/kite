import { describe, expect, it } from 'vitest';
import {
  getLegacyModUpgradeInfo,
  isLegacyModId,
  resolveCanonicalModId,
} from './legacyMods';

describe('legacyMods migration registry', () => {
  it('maps superseded v1/v2 mods to their v3 flagship replacements cleanly', () => {
    expect(isLegacyModId('git-timeline')).toBe(true);
    expect(isLegacyModId('agent-radar')).toBe(true);
    expect(isLegacyModId('approvals-triage')).toBe(true);
    expect(isLegacyModId('context-radar')).toBe(true);
    expect(isLegacyModId('scratchpad')).toBe(true);
    expect(isLegacyModId('scripts-runner')).toBe(true);
    expect(isLegacyModId('local-ports-watcher')).toBe(true);
    expect(isLegacyModId('focus-timer')).toBe(true);
    expect(isLegacyModId('prompt-deck')).toBe(true);

    expect(isLegacyModId('git-workbench')).toBe(false);
    expect(isLegacyModId('database-explorer')).toBe(false);
    expect(isLegacyModId('kitespace-spaces')).toBe(false);
    expect(isLegacyModId('kitespace-slots')).toBe(true);
    expect(isLegacyModId('peer-radar-mini')).toBe(true);
    expect(isLegacyModId('kitespace-bridge')).toBe(true);

    expect(resolveCanonicalModId('git-timeline')).toBe('git-workbench');
    expect(resolveCanonicalModId('agent-radar')).toBe('plan-blueprint-map');
    expect(resolveCanonicalModId('approvals-triage')).toBe('decisions-inbox');
    expect(resolveCanonicalModId('context-radar')).toBe('usage-insights');
    expect(resolveCanonicalModId('scratchpad')).toBe('interactive-docs');
    expect(resolveCanonicalModId('scripts-runner')).toBe('services-hub');
    expect(resolveCanonicalModId('local-ports-watcher')).toBe('services-hub');
    expect(resolveCanonicalModId('prompt-deck')).toBe('skills');
    expect(getLegacyModUpgradeInfo('focus-timer')?.replacementId).toBeNull();
    expect(resolveCanonicalModId('git-workbench')).toBe('git-workbench');
    expect(resolveCanonicalModId('kitespace-spaces')).toBe('kitespace-spaces');
    expect(resolveCanonicalModId('kitespace-slots')).toBe('kitespace-spaces');
    expect(resolveCanonicalModId('peer-radar-mini')).toBe('kitespace-spaces');
    expect(resolveCanonicalModId('kitespace-bridge')).toBe('kitespace-spaces');
  });
});
