import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import { consumeFreshContext, resolveSessionCommand } from './sessionCommands';

describe('session commands', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('resolves native (with and without instructions), advertised, and deterministic /compact and /compress commands', () => {
    expect(resolveSessionCommand('/compact', 'codex')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('  /compact  ', 'claude')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('/compact', 'omp')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('/compact', 'pi')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('/compact', 'opencode')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('/compress', 'hermes')).toEqual({
      kind: 'compact',
      command: '/compress',
      mode: 'native',
      supportsInstructions: true,
    });
    expect(
      resolveSessionCommand('/compact', 'grok', 'en', [{ name: '/compact' }])
    ).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: true,
    });
    // antigravity supports bare /compact natively without instructions
    expect(
      resolveSessionCommand('/compact', 'antigravity', 'en', [{ name: '/compact' }])
    ).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: false,
    });
    // Providers without native compaction use Kite's deterministic fallback
    expect(resolveSessionCommand('/compact', 'grok')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'deterministic',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('/compact', 'cursor')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'deterministic',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('/compact', 'gemini', 'es')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'deterministic',
      supportsInstructions: true,
    });
    expect(resolveSessionCommand('please /compact', 'codex')).toEqual({ kind: 'message' });
    expect(resolveSessionCommand('/compact now', 'claude')).toEqual({
      kind: 'compact',
      command: '/compact',
      mode: 'native',
      supportsInstructions: true,
      instructions: 'now',
    });
    expect(resolveSessionCommand('/compact now', 'antigravity')).toEqual({ kind: 'message' });
    expect(resolveSessionCommand('/Compact', 'codex')).toEqual({ kind: 'message' });
  });

  it('arms /clear (and /new alias for codex/antigravity) without dropping earlier messages', () => {
    expect(resolveSessionCommand('/clear', 'grok')).toEqual({
      kind: 'arm-clear',
      dropEarlierMessages: false,
    });
    expect(resolveSessionCommand('  /clear\n', 'codex')).toEqual({
      kind: 'arm-clear',
      dropEarlierMessages: false,
    });
    expect(resolveSessionCommand('/new', 'codex')).toEqual({
      kind: 'arm-clear',
      dropEarlierMessages: false,
    });
    expect(resolveSessionCommand('/new', 'antigravity')).toEqual({
      kind: 'arm-clear',
      dropEarlierMessages: false,
    });
    expect(resolveSessionCommand('/new', 'claude')).toEqual({ kind: 'message' });
    expect(resolveSessionCommand('later /clear', 'claude')).toEqual({ kind: 'message' });
    expect(resolveSessionCommand('/clear now', 'grok')).toEqual({ kind: 'message' });
    expect(resolveSessionCommand('/clear\n$review', 'grok')).toEqual({ kind: 'message' });
  });

  it('marks one following send as fresh context and then clears the armed flag', () => {
    const consumed = consumeFreshContext(true);
    expect(consumed).toEqual({ freshContext: true, armed: false });
    expect(consumeFreshContext(consumed.armed)).toEqual({ freshContext: false, armed: false });
    expect(consumeFreshContext(false)).toEqual({ freshContext: false, armed: false });
  });

  it('resolves /learn with optional focus into a skill authoring prompt', () => {
    const bare = resolveSessionCommand('/learn', 'claude');
    expect(bare.kind).toBe('learn');
    if (bare.kind === 'learn') {
      expect(bare.focus).toBe('');
      expect(bare.prompt).toContain('kite_skill');
    }

    const focused = resolveSessionCommand('  /learn release checklist  ', 'antigravity');
    expect(focused.kind).toBe('learn');
    if (focused.kind === 'learn') {
      expect(focused.focus).toBe('release checklist');
      expect(focused.prompt).toContain('Focus specifically on: release checklist.');
    }
  });
});
