import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GLOBAL_QUICK_COMMANDS,
  QUICK_COMMANDS_STORAGE_KEY,
  addQuickCommand,
  createDefaultQuickCommandsState,
  deleteQuickCommand,
  exportQuickCommandsJson,
  filterQuickCommands,
  importQuickCommandsJson,
  listQuickCommands,
  loadQuickCommandsState,
  resetQuickCommandsToDefaults,
  saveQuickCommandsState,
  updateQuickCommand,
  type StorageLike,
} from './quickCommandsStore';
import {
  getOsc8LinkActions,
  parseOsc8Links,
  parseOsc8Params,
  stripOsc8Sequences,
  validateOsc8Url,
} from './osc8Links';
import {
  ensureReadableContrast,
  getContrastRatio,
  importTerminalTheme,
  normalizeHexColor,
  parseGhosttyTheme,
  parseWarpTheme,
} from './terminalThemeImport';
import {
  extractBoundedScrollback,
  formatTerminalContextMarkdown,
  stripAnsiSequences,
} from './terminalContextExtract';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

describe('quickCommandsStore', () => {
  it('seeds sensible global defaults and supports CRUD across global and workspace scopes', () => {
    const initial = createDefaultQuickCommandsState();
    expect(initial.global.length).toBe(DEFAULT_GLOBAL_QUICK_COMMANDS.length);
    expect(initial.global.some((c) => c.kind === 'prompt')).toBe(true);
    expect(initial.global.some((c) => c.kind === 'command')).toBe(true);

    const addedGlobal = addQuickCommand(initial, {
      title: 'Type Check',
      body: 'npx tsc --noEmit',
      scope: 'global',
      tags: ['TS', 'ts', 'verify'],
    });
    expect(addedGlobal.command.tags).toEqual(['ts', 'verify']);

    const addedWsA = addQuickCommand(addedGlobal.state, {
      title: 'Deploy Staging',
      body: 'pnpm deploy:staging',
      scope: 'workspace',
      workspaceId: 'ws-a',
      kind: 'command',
    });
    const addedWsB = addQuickCommand(addedWsA.state, {
      title: 'Audit API',
      body: 'Check endpoint contracts for ws-b.',
      scope: 'workspace',
      workspaceId: 'ws-b',
      kind: 'prompt',
    });

    expect(listQuickCommands(addedWsB.state, { scope: 'workspace', workspaceId: 'ws-a' })).toHaveLength(1);
    expect(listQuickCommands(addedWsB.state, { scope: 'workspace', workspaceId: 'ws-b' })).toHaveLength(1);
    expect(listQuickCommands(addedWsB.state, { scope: 'workspace', workspaceId: 'ws-missing' })).toHaveLength(0);

    const updated = updateQuickCommand(
      addedWsB.state,
      addedWsA.command.id,
      { title: 'Deploy Preview', tags: ['deploy', 'preview'] },
      'ws-a',
    );
    expect(updated.command?.title).toBe('Deploy Preview');
    expect(updated.command?.tags).toEqual(['deploy', 'preview']);

    const deleted = deleteQuickCommand(updated.state, addedWsA.command.id, 'ws-a');
    expect(deleted.removed).toBe(true);
    expect(listQuickCommands(deleted.state, { scope: 'workspace', workspaceId: 'ws-a' })).toHaveLength(0);
    expect(listQuickCommands(deleted.state, { scope: 'workspace', workspaceId: 'ws-b' })).toHaveLength(1);
  });

  it('rejects invalid CRUD inputs', () => {
    const state = createDefaultQuickCommandsState();
    expect(() => addQuickCommand(state, { title: '   ', body: 'echo ok', scope: 'global' })).toThrow();
    expect(() => addQuickCommand(state, { title: 'Empty', body: '', scope: 'global' })).toThrow();
    expect(() => addQuickCommand(state, { title: 'No WS', body: 'ls', scope: 'workspace' })).toThrow();
  });

  it('filters case-insensitively across title, body, description, kind, and tags', () => {
    const state = createDefaultQuickCommandsState();
    expect(filterQuickCommands(state.global, 'GIT status')).toHaveLength(1);
    expect(filterQuickCommands(state.global, 'prompt failure')).toHaveLength(1);
    expect(filterQuickCommands(state.global, 'nonexistent-token')).toHaveLength(0);
  });

  it('persists, recovers from corrupt storage, and supports JSON export/import', () => {
    const storage = createMemoryStorage();
    const { state } = addQuickCommand(createDefaultQuickCommandsState(), {
      title: 'Lint',
      body: 'npm run lint',
      scope: 'workspace',
      workspaceId: 'ws-1',
    });

    expect(saveQuickCommandsState(state, storage)).toBe(true);
    expect(loadQuickCommandsState(storage)).toEqual(state);

    storage.setItem(QUICK_COMMANDS_STORAGE_KEY, '{not valid json');
    expect(loadQuickCommandsState(storage)).toEqual(createDefaultQuickCommandsState());

    const json = exportQuickCommandsJson(state);
    const merged = importQuickCommandsJson(json, 'merge', createDefaultQuickCommandsState());
    expect(merged.importedCount).toBe(state.global.length + 1);
    expect(merged.state.workspaces['ws-1']).toHaveLength(1);

    const replaced = importQuickCommandsJson(json, 'replace');
    expect(replaced.state).toEqual(state);
    expect(() => importQuickCommandsJson('{"version":99}')).toThrow();

    const resetWs = resetQuickCommandsToDefaults(state, 'workspace', 'ws-1');
    expect(resetWs.workspaces['ws-1']).toBeUndefined();
  });
});

describe('osc8Links', () => {
  it('parses BEL and ST terminated OSC 8 hyperlinks with optional id params', () => {
    const input =
      'Open \u001b]8;id=doc-1:foo=bar;https://example.com/docs\u0007Docs\u001b]8;;\u0007 ' +
      'and \u001b]8;;http://localhost:5173/app\u001b\\App\u001b]8;;\u001b\\!';
    const links = parseOsc8Links(input);

    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      url: 'https://example.com/docs',
      label: 'Docs',
      id: 'doc-1',
      params: { id: 'doc-1', foo: 'bar' },
      safe: true,
      protocol: 'https:',
    });
    expect(links[1]).toMatchObject({
      url: 'http://localhost:5173/app',
      label: 'App',
      safe: true,
      protocol: 'http:',
    });
    expect(stripOsc8Sequences(input)).toBe('Open Docs and App!');
  });

  it('handles params, unterminated sequences, and unsafe URLs safely', () => {
    expect(parseOsc8Params('id=abc:group=1')).toEqual({ id: 'abc', group: '1' });
    expect(parseOsc8Links('\u001b]8;;https://example.com\u0007dangling')).toEqual([]);

    const evil = 'Click \u001b]8;;javascript:alert(1)\u0007Here\u001b]8;;\u0007';
    const parsedEvil = parseOsc8Links(evil);
    expect(parsedEvil).toHaveLength(1);
    expect(parsedEvil[0].safe).toBe(false);
    expect(parsedEvil[0].reason).toMatch(/scheme/i);

    expect(validateOsc8Url('data:text/html,<script>alert(1)</script>').safe).toBe(false);
    expect(validateOsc8Url('vbscript:msgbox(1)').safe).toBe(false);
    expect(validateOsc8Url('https://example.com/\nspoof').safe).toBe(false);
    expect(validateOsc8Url('file:///tmp/report.txt').safe).toBe(true);
    expect(validateOsc8Url('').safe).toBe(false);
  });

  it('returns correct action descriptors for safe web, file, and unsafe URLs', () => {
    expect(getOsc8LinkActions('https://example.com').map((a) => a.label)).toEqual([
      'Open in Kite Browser',
      'Open in System Browser',
      'Copy URL',
    ]);
    expect(getOsc8LinkActions('file:///C:/repo/README.md').map((a) => a.label)).toEqual([
      'Open in System Browser',
      'Copy URL',
    ]);
    expect(getOsc8LinkActions('javascript:void(0)')).toEqual([]);
  });
});

describe('terminalThemeImport', () => {
  it('normalizes hex formats and parses Ghostty config themes', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc');
    expect(normalizeHexColor('112233ff')).toBe('#112233');
    expect(normalizeHexColor('invalid')).toBeNull();

    const ghostty = `
      # Sample Ghostty theme
      background = #10141d
      foreground = #e2e8f0
      cursor-color = #38bdf8
      selection-background = #1e293b
      selection-foreground = #f8fafc
      palette = 0=#0f172a
      palette = 1=#f43f5e # red accent
      palette = 15=#ffffff
    `;
    const theme = parseGhosttyTheme(ghostty, 'Midnight');
    expect(theme.format).toBe('ghostty');
    expect(theme.name).toBe('Midnight');
    expect(theme.mode).toBe('dark');
    expect(theme.background).toBe('#10141d');
    expect(theme.foreground).toBe('#e2e8f0');
    expect(theme.cursor).toBe('#38bdf8');
    expect(theme.ansi).toHaveLength(16);
    expect(theme.ansi[0]).toBe('#0f172a');
    expect(theme.ansi[1]).toBe('#f43f5e');
    expect(theme.ansi[15]).toBe('#ffffff');
    expect(theme.contrastAdjusted).toBe(false);
    expect(theme.contrastRatio).toBeGreaterThanOrEqual(4.5);
  });

  it('parses Warp YAML themes and auto-detects format', () => {
    const warp = `
      name: Ocean Dusk
      details: darker
      background: '#0d1117'
      foreground: '#c9d1d9'
      accent: '#58a6ff'
      cursor: '#79c0ff'
      terminal_colors:
        normal:
          black: '#010409'
          red: '#ff7b72'
          green: '#3fb950'
        bright:
          cyan: '#56d4dd'
          white: '#ffffff'
    `;
    const theme = importTerminalTheme(warp);
    expect(theme.format).toBe('warp');
    expect(theme.name).toBe('Ocean Dusk');
    expect(theme.mode).toBe('dark');
    expect(theme.ansi).toHaveLength(16);
    expect(theme.ansi[0]).toBe('#010409');
    expect(theme.ansi[1]).toBe('#ff7b72');
    expect(theme.ansi[2]).toBe('#3fb950');
    expect(theme.ansi[14]).toBe('#56d4dd');
    expect(theme.ansi[15]).toBe('#ffffff');
  });

  it('auto-adjusts unreadable foreground/background pairs to WCAG AA contrast', () => {
    const compliant = ensureReadableContrast('#fafafa', '#0a0a0a');
    expect(compliant.adjusted).toBe(false);
    expect(compliant.ratio).toBeGreaterThanOrEqual(4.5);

    const lowContrastDark = ensureReadableContrast('#222222', '#101010');
    expect(lowContrastDark.adjusted).toBe(true);
    expect(getContrastRatio(lowContrastDark.color, '#101010')).toBeGreaterThanOrEqual(4.5);

    const lowContrastLight = ensureReadableContrast('#d4d4d4', '#fafafa');
    expect(lowContrastLight.adjusted).toBe(true);
    expect(getContrastRatio(lowContrastLight.color, '#fafafa')).toBeGreaterThanOrEqual(4.5);

    const brokenTheme = parseWarpTheme(`
      background: '#111111'
      foreground: '#1e1e1e'
    `);
    expect(brokenTheme.contrastAdjusted).toBe(true);
    expect(brokenTheme.contrastRatio).toBeGreaterThanOrEqual(4.5);
  });
});

describe('terminalContextExtract', () => {
  it('strips ANSI, OSC, DCS, and carriage-return overwrites while preserving OSC 8 labels', () => {
    const raw =
      '\u001b]0;build-shell\u0007' +
      '\u001b[32mPASS\u001b[0m \u001b]8;;https://example.com\u0007report\u001b]8;;\u0007\r\n' +
      'progress 10%\rprogress 100%\n' +
      '\u001bP+q544e\u001b\\done\u0007';
    expect(stripAnsiSequences(raw)).toBe('PASS report\nprogress 100%\ndone');
  });

  it('bounds scrollback by maxLines and maxChars keeping the latest tail', () => {
    const lines = Array.from({ length: 10 }, (_, idx) => `line-${idx + 1}`).join('\n');
    const byLines = extractBoundedScrollback(lines, { maxLines: 3 });
    expect(byLines).toEqual({
      text: 'line-8\nline-9\nline-10',
      lineCount: 3,
      originalLineCount: 10,
      truncated: true,
    });

    const byChars = extractBoundedScrollback('alpha-0001\nbeta-0002\ngamma-0003\ndelta-0004', {
      maxLines: 50,
      maxChars: 22,
    });
    expect(byChars.truncated).toBe(true);
    expect(byChars.text.length).toBeLessThanOrEqual(22);
    expect(byChars.text.endsWith('delta-0004')).toBe(true);
  });

  it('formats clean markdown context snippets and handles embedded triple backticks', () => {
    const snippet = formatTerminalContextMarkdown({
      text: '\u001b[31mError\u001b[0m\n```json\n{"ok":false}\n```',
      source: 'selection',
      sessionId: 'sess-42',
      cwd: '/repo',
    });
    expect(snippet.markdown).toContain('Terminal context (selection)');
    expect(snippet.markdown).toContain('cwd: `/repo`');
    expect(snippet.markdown).toContain('session: `sess-42`');
    expect(snippet.markdown).toContain('````text');
    expect(snippet.markdown).toContain('Error\n```json\n{"ok":false}\n```');
    expect(snippet.truncated).toBe(false);

    const empty = formatTerminalContextMarkdown({ text: '\u001b[0m  \n', source: 'scrollback' });
    expect(empty.markdown).toBe('');
  });
});
