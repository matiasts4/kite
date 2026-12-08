import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n/core';
import {
  buildCommandMenuItems,
  commandQueryAt,
  replaceCommandToken,
} from './composerCommandModel';

describe('composerCommandModel', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { language: 'en-US' });
    resetAppLocaleForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetAppLocaleForTests();
  });
  describe('commandQueryAt', () => {
    it('triggers / at start of input with optional leading spaces or tabs', () => {
      expect(commandQueryAt('/', 1)).toEqual({
        trigger: '/',
        start: 0,
        end: 1,
        query: '',
        position: 'start',
      });
      expect(commandQueryAt('  /cl', 5)).toEqual({
        trigger: '/',
        start: 2,
        end: 5,
        query: 'cl',
        position: 'start',
      });
      expect(commandQueryAt('\t/mo', 4)).toEqual({
        trigger: '/',
        start: 1,
        end: 4,
        query: 'mo',
        position: 'start',
      });
    });

    it('closes immediately when whitespace follows the command or when a second slash appears', () => {
      expect(commandQueryAt('/swarm ', 7)).toBeNull();
      expect(commandQueryAt('/swarm audit auth', 17)).toBeNull();
      expect(commandQueryAt('/src/foo', 8)).toBeNull();
      expect(commandQueryAt('https://example.com', 19)).toBeNull();
      expect(commandQueryAt('hello /model', 12)).toBeNull();
    });

    it('triggers / at start of a subsequent line with position line', () => {
      expect(commandQueryAt('hello\n/mo', 9)).toEqual({
        trigger: '/',
        start: 6,
        end: 9,
        query: 'mo',
        position: 'line',
      });
      expect(commandQueryAt('hello\n  /', 9)).toEqual({
        trigger: '/',
        start: 8,
        end: 9,
        query: '',
        position: 'line',
      });
    });

    it('triggers $ at start of input or after whitespace on any line', () => {
      expect(commandQueryAt('$', 1)).toEqual({
        trigger: '$',
        start: 0,
        end: 1,
        query: '',
        position: 'start',
      });
      expect(commandQueryAt('use $rev', 8)).toEqual({
        trigger: '$',
        start: 4,
        end: 8,
        query: 'rev',
        position: 'inline',
      });
      expect(commandQueryAt('hello\n$rev', 10)).toEqual({
        trigger: '$',
        start: 6,
        end: 10,
        query: 'rev',
        position: 'line',
      });
      expect(commandQueryAt('use $rev ', 9)).toBeNull();
      expect(commandQueryAt('price$5', 7)).toBeNull();
    });

    it('uses only text before caret when caret is mid-draft', () => {
      expect(commandQueryAt('/cl\nmore', 3)).toEqual({
        trigger: '/',
        start: 0,
        end: 3,
        query: 'cl',
        position: 'start',
      });
    });
  });

  describe('buildCommandMenuItems', () => {
    it('filters built-in commands by provider capabilities and shows /kite-swarm only on antigravity/default', () => {
      const grokItems = buildCommandMenuItems({
        trigger: '/',
        query: '',
        position: 'start',
        provider: 'grok',
        skills: [],
      });
      const grokNames = grokItems.map((item) => item.label);
      expect(grokNames).toContain('/clear');
      expect(grokNames).toContain('/model');
      expect(grokNames).toContain('/side');
      expect(grokNames).toContain('/btw');
      expect(grokNames).toContain('/swarm');
      expect(grokNames).not.toContain('/kite-swarm');
      expect(grokNames).not.toContain('/compact');
      expect(grokNames).not.toContain('/goal');

      const codexItems = buildCommandMenuItems({
        trigger: '/',
        query: '',
        position: 'start',
        provider: 'codex',
        skills: [],
      });
      const codexNames = codexItems.map((item) => item.label);
      expect(codexNames).toContain('/compact');
      expect(codexNames).toContain('/goal');
      expect(codexNames).not.toContain('/kite-swarm');

      const agyItems = buildCommandMenuItems({
        trigger: '/',
        query: '',
        position: 'start',
        provider: 'antigravity',
        skills: [],
      });
      expect(agyItems.map((item) => item.label)).toContain('/kite-swarm');
    });

    it('sets dynamic /swarm description based on antigravitySwarmEngine', () => {
      const nativeSwarm = buildCommandMenuItems({
        trigger: '/',
        query: 'swarm',
        position: 'start',
        provider: 'antigravity',
        skills: [],
        antigravitySwarmEngine: 'native',
      }).find((item) => item.label === '/swarm');
      expect(nativeSwarm?.description).toBe('Launch native Antigravity Swarm');

      const kiteSwarm = buildCommandMenuItems({
        trigger: '/',
        query: 'swarm',
        position: 'start',
        provider: 'antigravity',
        skills: [],
        antigravitySwarmEngine: 'kite',
      }).find((item) => item.label === '/swarm');
      expect(kiteSwarm?.description).toBe('Launch Kite Cross-Provider Swarm');
    });

    it('allows only line-anywhere commands (and skills) when position is line', () => {
      const items = buildCommandMenuItems({
        trigger: '/',
        query: '',
        position: 'line',
        provider: 'codex',
        skills: ['review'],
      });
      expect(items.map((item) => item.label)).toEqual(['/model', '$review']);
    });

    it('merges dynamic providerCommands normalized to leading / and deduplicates against active built-ins', () => {
      const items = buildCommandMenuItems({
        trigger: '/',
        query: '',
        position: 'start',
        provider: 'antigravity',
        skills: [],
        providerCommands: [
          { name: 'plan', description: 'Enter planning mode', inputHint: '<task>' },
          { name: '/compact', description: 'Provider native compact' },
          { name: 'MODEL', description: 'Duplicate built-in should be ignored' },
          { name: '  ', description: 'Blank name ignored' },
        ],
      });
      const providerCmds = items.filter((item) => item.kind === 'provider-command');
      expect(providerCmds.map((item) => item.label)).toEqual(['/plan', '/compact']);
      expect(providerCmds[0]).toMatchObject({
        insertText: '/plan',
        description: 'Enter planning mode',
        hint: '<task>',
      });
      expect(items.filter((item) => item.label.toLowerCase() === '/model')).toHaveLength(1);
    });

    it('returns only skills in $ mode, and places skills after commands in / mode', () => {
      const dollarItems = buildCommandMenuItems({
        trigger: '$',
        query: 'rev',
        position: 'start',
        provider: 'codex',
        skills: ['review', 'deploy'],
      });
      expect(dollarItems).toHaveLength(1);
      expect(dollarItems[0]).toMatchObject({
        kind: 'skill',
        label: '$review',
        insertText: '$review',
      });

      const slashItems = buildCommandMenuItems({
        trigger: '/',
        query: '',
        position: 'start',
        provider: 'grok',
        skills: ['review'],
      });
      const lastCommandIdx = slashItems.findIndex((item) => item.kind === 'skill') - 1;
      expect(lastCommandIdx).toBeGreaterThanOrEqual(0);
      expect(slashItems.slice(0, lastCommandIdx + 1).every((item) => item.kind !== 'skill')).toBe(true);
      expect(slashItems.slice(lastCommandIdx + 1).every((item) => item.kind === 'skill')).toBe(true);
    });

    it('ranks exact and prefix matches before substring matches', () => {
      const items = buildCommandMenuItems({
        trigger: '/',
        query: 'swarm',
        position: 'start',
        provider: 'antigravity',
        skills: [],
        providerCommands: [{ name: 'my-swarm-helper', description: 'Helper' }],
      });
      expect(items.map((item) => item.label)).toEqual(['/swarm', '/kite-swarm', '/my-swarm-helper']);
    });
  });

  describe('replaceCommandToken', () => {
    it('replaces only [start, end] and returns updated text and caret', () => {
      expect(replaceCommandToken('hello\n/mo world', { start: 6, end: 9 }, '/model ')).toEqual({
        nextText: 'hello\n/model  world',
        nextCaret: 13,
      });
      expect(replaceCommandToken('/cl', { start: 0, end: 3 }, '/clear')).toEqual({
        nextText: '/clear',
        nextCaret: 6,
      });
    });
  });

  it('localizes descriptions, hints, and badges across en and es while preserving /command labels', () => {
    const enItems = buildCommandMenuItems({
      trigger: '/',
      query: '',
      position: 'start',
      provider: 'antigravity',
      skills: ['review'],
      antigravitySwarmEngine: 'native',
      locale: 'en',
    });
    const esItems = buildCommandMenuItems({
      trigger: '/',
      query: '',
      position: 'start',
      provider: 'antigravity',
      skills: ['review'],
      antigravitySwarmEngine: 'native',
      locale: 'es',
    });

    expect(enItems.find((item) => item.label === '/swarm')?.description).toBe(
      'Launch native Antigravity Swarm',
    );
    expect(esItems.find((item) => item.label === '/swarm')?.description).toBe(
      'Lanzar Swarm nativo de Antigravity',
    );
    expect(enItems.find((item) => item.label === '$review')?.badge).toBe('Skill');
    expect(esItems.find((item) => item.label === '$review')?.badge).toBe('Habilidad');
  });
});
