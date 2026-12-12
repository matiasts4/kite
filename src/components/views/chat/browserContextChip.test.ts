import { describe, expect, it } from 'vitest';
import {
  appendBrowserContextToDraft,
  browserContextChipLabel,
  decodeBrowserContext,
  draftHasBrowserContext,
  encodeBrowserContext,
  expandBrowserContext,
  extractBrowserContextBlocks,
  reencodeBrowserContextBlocks,
  removeBrowserContextAt,
  splitBrowserContextFromDraft,
  summarizeBrowserContextInText,
  type BrowserContextPayload,
} from './browserContextChip';

describe('browserContextChip', () => {
  it('encodes, decodes, splits, and expands element context while preserving user prose', () => {
    const element: BrowserContextPayload = {
      kind: 'element',
      url: 'http://127.0.0.1:4173/dashboard',
      selector: 'button#inc-btn',
      tag: 'button',
      text: 'Increment Counter',
      outerHtml: '<button id="inc-btn" class="primary">Increment Counter</button>',
      rect: { x: 24, y: 80, width: 148, height: 36 },
    };

    const token = encodeBrowserContext(element);
    expect(token.startsWith('\u{E004}')).toBe(true);
    expect(token.endsWith('\u{E005}')).toBe(true);
    expect(decodeBrowserContext(token)).toEqual(element);

    const draft = appendBrowserContextToDraft('Make this button green', element);
    expect(draftHasBrowserContext(draft)).toBe(true);

    const split = splitBrowserContextFromDraft(draft);
    expect(split.prose).toBe('Make this button green');
    expect(split.items).toHaveLength(1);
    expect(split.items[0].context).toEqual(element);

    const expanded = expandBrowserContext(draft);
    expect(expanded).toBe(
      [
        '[Browser Element: `button#inc-btn` on `http://127.0.0.1:4173/dashboard`]',
        '- Text: "Increment Counter"',
        '- Box: 148x36px',
        '```html',
        '<button id="inc-btn" class="primary">Increment Counter</button>',
        '```',
        '',
        'Make this button green',
      ].join('\n'),
    );

    const extracted = extractBrowserContextBlocks(expanded);
    expect(extracted.prose).toBe('Make this button green');
    expect(extracted.items).toEqual([
      {
        kind: 'element',
        url: 'http://127.0.0.1:4173/dashboard',
        selector: 'button#inc-btn',
        text: 'Increment Counter',
        outerHtml: '<button id="inc-btn" class="primary">Increment Counter</button>',
        rect: { x: 0, y: 0, width: 148, height: 36 },
      },
    ]);

    const reencoded = reencodeBrowserContextBlocks(expanded);
    expect(splitBrowserContextFromDraft(reencoded).prose).toBe('Make this button green');
    expect(splitBrowserContextFromDraft(reencoded).items).toHaveLength(1);
  });

  it('round-trips quotes and console/network diagnostics cleanly', () => {
    const quote: BrowserContextPayload = {
      kind: 'quote',
      url: 'https://example.com/docs',
      text: 'Line one\nLine two',
    };
    const consoleDiag: BrowserContextPayload = {
      kind: 'diagnostic',
      source: 'console',
      text: '[Browser Console ERROR] TypeError: cannot read x\nSource: http://localhost:5173/main.tsx:88',
    };
    const networkDiag: BrowserContextPayload = {
      kind: 'diagnostic',
      source: 'network',
      text: '[Browser Network GET 500] http://localhost:5173/api/users\nError: Internal Server Error',
    };

    let draft = '';
    draft = appendBrowserContextToDraft(draft, quote);
    draft = appendBrowserContextToDraft(draft, consoleDiag);
    draft = appendBrowserContextToDraft(draft, networkDiag);
    draft = `${draft}Fix these issues`;

    expect(splitBrowserContextFromDraft(draft).items).toHaveLength(3);
    expect(splitBrowserContextFromDraft(draft).prose).toBe('Fix these issues');

    const expanded = expandBrowserContext(draft);
    const extracted = extractBrowserContextBlocks(expanded);
    expect(extracted.prose).toBe('Fix these issues');
    expect(extracted.items).toEqual([quote, consoleDiag, networkDiag]);

    const afterRemoveMiddle = removeBrowserContextAt(draft, 1);
    const remaining = splitBrowserContextFromDraft(afterRemoveMiddle);
    expect(remaining.items.map((item) => item.context.kind)).toEqual(['quote', 'diagnostic']);
    expect(remaining.items[1].context.source).toBe('network');
    expect(remaining.prose).toBe('Fix these issues');
  });

  it('formats concise pill labels and summarizes context-only messages for the turn rail', () => {
    const el: BrowserContextPayload = {
      kind: 'element',
      selector: 'button#inc-btn',
      text: 'Increment',
    };
    expect(browserContextChipLabel(el)).toEqual({
      category: 'Browser',
      detail: 'button#inc-btn',
      fullLabel: 'Browser · button#inc-btn',
    });

    const expandedOnly = expandBrowserContext(appendBrowserContextToDraft('', el));
    expect(summarizeBrowserContextInText(expandedOnly)).toBe('Browser · button#inc-btn');
    expect(summarizeBrowserContextInText(`${expandedOnly}\n\nChange border radius`)).toBe(
      'Change border radius',
    );
  });
});
