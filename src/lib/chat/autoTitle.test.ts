import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUTO_TITLE_MAX_LEN,
  FALLBACK_AUTO_TITLE,
  generateZeroLlmAutoTitle,
  shouldAutoTitleThread,
} from './autoTitle';

describe('shouldAutoTitleThread', () => {
  it('returns true for empty, nullish, and generic placeholder titles', () => {
    expect(shouldAutoTitleThread(null)).toBe(true);
    expect(shouldAutoTitleThread(undefined)).toBe(true);
    expect(shouldAutoTitleThread('')).toBe(true);
    expect(shouldAutoTitleThread('   ')).toBe(true);
    expect(shouldAutoTitleThread('New chat')).toBe(true);
    expect(shouldAutoTitleThread('New thread')).toBe(true);
    expect(shouldAutoTitleThread('Untitled')).toBe(true);
    expect(shouldAutoTitleThread('Untitled 3')).toBe(true);
    expect(shouldAutoTitleThread('New conversation #2')).toBe(true);
    expect(shouldAutoTitleThread('Nueva conversación')).toBe(true);
  });

  it('returns false for custom user-authored or synthesized titles', () => {
    expect(shouldAutoTitleThread('Fix WebSocket reconnect race')).toBe(false);
    expect(shouldAutoTitleThread('OmniSearch modal')).toBe(false);
    expect(shouldAutoTitleThread('Refactor autoTitle.ts')).toBe(false);
  });
});

describe('generateZeroLlmAutoTitle', () => {
  it('strips slash commands, greetings, and polite filler in English and Spanish', () => {
    expect(
      generateZeroLlmAutoTitle('/plan Hey, please can you fix the auth token refresh bug?')
    ).toBe('Fix the auth token refresh bug');

    expect(
      generateZeroLlmAutoTitle('Hola! por favor necesito que optimices el render de la sidebar.')
    ).toBe('Optimices el render de la sidebar');
  });

  it('strips markdown fences, URLs, and verbose path boilerplate while keeping identifiers', () => {
    const prompt = [
      'Check https://example.com/docs/api and C:\\Users\\PC\\Desktop\\Proyectos\\kite\\src\\lib\\ipc\\core.ts',
      '```ts',
      'const ignored = 123;',
      '```',
    ].join('\n');

    expect(generateZeroLlmAutoTitle(prompt)).toBe('Check and core.ts');
  });

  it('preserves technical identifier casing when prompt starts with an identifier', () => {
    expect(
      generateZeroLlmAutoTitle('`useNavigationHistory` fails on Alt+ArrowLeft')
    ).toBe('useNavigationHistory fails on Alt+ArrowLeft');
  });

  it('caps length at 56 chars by default without mid-word truncation', () => {
    const longPrompt =
      'Please implement deterministic cross-workspace search indexing with instant keyboard navigation and snippet highlighting';
    const title = generateZeroLlmAutoTitle(longPrompt);

    expect(title.length).toBeLessThanOrEqual(DEFAULT_AUTO_TITLE_MAX_LEN);
    expect(title.endsWith('…')).toBe(true);
    expect(title).not.toMatch(/\s…$/);
    // Verify it broke at a word boundary rather than splitting "navigation"
    expect(title).toBe('Implement deterministic cross-workspace search…');
  });

  it('falls back to workspace-qualified or default title when prompt has no meaningful text', () => {
    expect(generateZeroLlmAutoTitle('   ', { workspaceName: 'kite-core' })).toBe(
      'Workspace · kite-core'
    );
    expect(generateZeroLlmAutoTitle('```js\nconsole.log(1)\n```', { workspaceName: 'kite' })).toBe(
      'Workspace · kite'
    );
    expect(generateZeroLlmAutoTitle('/plan hola')).toBe(FALLBACK_AUTO_TITLE);
    expect(generateZeroLlmAutoTitle('https://kitecode.dev')).toBe(FALLBACK_AUTO_TITLE);
  });
});
